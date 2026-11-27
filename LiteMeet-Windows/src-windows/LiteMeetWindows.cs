using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LiteMeetP2P
{
    /// <summary>
    /// Zero-Dependency Embedded HTTP + SSE P2P Signaling Server for Windows.
    /// Runs natively inside LiteMeet P2P.exe using standard .NET sockets—no Node.js required on Windows!
    /// Serves `./dist` static files and implements `/api/p2p/*` with the strict Join Screen Active Guard.
    /// </summary>
    public class EmbeddedP2PServer
    {
        private TcpListener listener;
        private int port;
        private string distDir;
        private bool running = false;

        private class PeerSession
        {
            public string SessionKey;
            public string InstanceId;
            public bool OnJoinScreen;
            public Stream SseStream;
            public object SseLock = new object();
        }

        private class PendingHandshake
        {
            public ManualResetEventSlim WaitEvent = new ManualResetEventSlim(false);
            public string AnswerJson;
        }

        private ConcurrentDictionary<string, PeerSession> activePeers = new ConcurrentDictionary<string, PeerSession>();
        private ConcurrentDictionary<string, PendingHandshake> pendingHandshakes = new ConcurrentDictionary<string, PendingHandshake>();

        public EmbeddedP2PServer(int port, string distDir)
        {
            this.port = port;
            this.distDir = distDir;
        }

        public void Start()
        {
            try
            {
                listener = new TcpListener(IPAddress.Any, port);
                listener.Start();
                running = true;
                Task.Run(() => AcceptLoop());
            }
            catch
            {
                // Port 5174 is already served (e.g. by Node or existing instance)
            }
        }

        private async Task AcceptLoop()
        {
            while (running)
            {
                try
                {
                    TcpClient client = await listener.AcceptTcpClientAsync();
                    _ = Task.Run(() => HandleClient(client));
                }
                catch
                {
                    if (!running) break;
                }
            }
        }

        public static string GetPrimaryLanIp()
        {
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus == OperationalStatus.Up &&
                        ni.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                    {
                        foreach (UnicastIPAddressInformation ip in ni.GetIPProperties().UnicastAddresses)
                        {
                            if (ip.Address.AddressFamily == AddressFamily.InterNetwork)
                            {
                                return ip.Address.ToString();
                            }
                        }
                    }
                }
            }
            catch { }
            return "127.0.0.1";
        }

        private void HandleClient(TcpClient client)
        {
            try
            {
                NetworkStream stream = client.GetStream();
                byte[] buffer = new byte[65536];
                int bytesRead = stream.Read(buffer, 0, buffer.Length);
                if (bytesRead <= 0) { client.Close(); return; }

                string rawReq = Encoding.UTF8.GetString(buffer, 0, bytesRead);
                int headerEnd = rawReq.IndexOf("\r\n\r\n");
                if (headerEnd < 0) { client.Close(); return; }

                string headerPart = rawReq.Substring(0, headerEnd);
                string[] lines = headerPart.Split(new[] { "\r\n" }, StringSplitOptions.None);
                string[] reqLine = lines[0].Split(' ');
                if (reqLine.Length < 2) { client.Close(); return; }

                string method = reqLine[0].ToUpperInvariant();
                string fullUrl = reqLine[1];

                int contentLength = 0;
                foreach (string line in lines)
                {
                    if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    {
                        int.TryParse(line.Substring(15).Trim(), out contentLength);
                    }
                }

                int bodyBytesAlready = bytesRead - (headerEnd + 4);
                MemoryStream bodyMs = new MemoryStream();
                if (bodyBytesAlready > 0)
                {
                    bodyMs.Write(buffer, headerEnd + 4, bodyBytesAlready);
                }
                while (bodyMs.Length < contentLength)
                {
                    int r = stream.Read(buffer, 0, buffer.Length);
                    if (r <= 0) break;
                    bodyMs.Write(buffer, 0, r);
                }
                string bodyStr = Encoding.UTF8.GetString(bodyMs.ToArray());

                if (method == "OPTIONS")
                {
                    SendJson(stream, 204, "");
                    client.Close();
                    return;
                }

                string pathOnly = fullUrl;
                string queryOnly = "";
                int qIdx = fullUrl.IndexOf('?');
                if (qIdx >= 0)
                {
                    pathOnly = fullUrl.Substring(0, qIdx);
                    queryOnly = fullUrl.Substring(qIdx + 1);
                }

                // 1. Network Info
                if (pathOnly == "/api/p2p/network-info" && method == "GET")
                {
                    string ip = GetPrimaryLanIp();
                    string json = "{\"ips\":[{\"name\":\"lan\",\"address\":\"" + ip + "\"}],\"primaryIp\":\"" + ip + "\",\"port\":" + port + "}";
                    SendJson(stream, 200, json);
                    client.Close();
                    return;
                }

                // 2. Join Screen SSE Stream
                if (pathOnly == "/api/p2p/join-stream" && method == "GET")
                {
                    string sessionKey = ExtractQueryParam(queryOnly, "sessionKey").ToUpperInvariant();
                    string instanceId = ExtractQueryParam(queryOnly, "instanceId");

                    string sseHeaders =
                        "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: text/event-stream\r\n" +
                        "Cache-Control: no-cache\r\n" +
                        "Connection: keep-alive\r\n" +
                        "Access-Control-Allow-Origin: *\r\n\r\n";
                    byte[] hBytes = Encoding.UTF8.GetBytes(sseHeaders);
                    stream.Write(hBytes, 0, hBytes.Length);

                    PeerSession ps = new PeerSession
                    {
                        SessionKey = sessionKey,
                        InstanceId = instanceId,
                        OnJoinScreen = true,
                        SseStream = stream
                    };
                    activePeers[sessionKey] = ps;

                    WriteSseEvent(ps, "{\"type\":\"registered\",\"sessionKey\":\"" + sessionKey + "\",\"onJoinScreen\":true}");

                    // Keep SSE stream open while client is connected on Join Screen
                    byte[] pingBuf = new byte[1];
                    while (client.Connected)
                    {
                        Thread.Sleep(2000);
                    }
                    ps.OnJoinScreen = false;
                    return;
                }

                // 3. Join Screen Guard State Update
                if (pathOnly == "/api/p2p/join-state" && method == "POST")
                {
                    string sessionKey = ExtractJsonString(bodyStr, "sessionKey").ToUpperInvariant();
                    bool onJoin = bodyStr.IndexOf("\"onJoinScreen\":true", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                  bodyStr.IndexOf("\"onJoinScreen\": true", StringComparison.OrdinalIgnoreCase) >= 0;
                    PeerSession ps;
                    if (activePeers.TryGetValue(sessionKey, out ps))
                    {
                        ps.OnJoinScreen = onJoin;
                    }
                    SendJson(stream, 200, "{\"ok\":true,\"onJoinScreen\":" + (onJoin ? "true" : "false") + "}");
                    client.Close();
                    return;
                }

                // 4. Connect Offer (Peer B -> Peer A on Join Screen)
                if (pathOnly == "/api/p2p/connect" && method == "POST")
                {
                    string targetKey = ExtractJsonString(bodyStr, "sessionKey").ToUpperInvariant();
                    PeerSession targetPeer;
                    if (!activePeers.TryGetValue(targetKey, out targetPeer) || !targetPeer.OnJoinScreen || targetPeer.SseStream == null)
                    {
                        SendJson(stream, 403, "{\"ok\":false,\"code\":\"PEER_NOT_ON_JOIN_SCREEN\",\"error\":\"Connection rejected: The other user is NOT currently on the Join Screen (or the Session Key is invalid).\"}");
                        client.Close();
                        return;
                    }

                    string hsId = "hs_" + DateTime.UtcNow.Ticks;
                    PendingHandshake pending = new PendingHandshake();
                    pendingHandshakes[hsId] = pending;

                    // Forward the entire connect payload as an incoming-offer event to Peer A's SSE stream
                    string trimmedBody = bodyStr.Trim();
                    string innerFields = trimmedBody.StartsWith("{") && trimmedBody.EndsWith("}")
                        ? trimmedBody.Substring(1, trimmedBody.Length - 2)
                        : "";
                    string ssePayload = "{\"type\":\"incoming-offer\",\"handshakeId\":\"" + hsId + "\"," + innerFields + "}";
                    WriteSseEvent(targetPeer, ssePayload);

                    bool answered = pending.WaitEvent.Wait(12000);
                    PendingHandshake removed;
                    pendingHandshakes.TryRemove(hsId, out removed);

                    if (!answered || string.IsNullOrEmpty(pending.AnswerJson))
                    {
                        SendJson(stream, 408, "{\"ok\":false,\"error\":\"Handshake timed out waiting for peer SDP answer.\"}");
                    }
                    else
                    {
                        string ansTrimmed = pending.AnswerJson.Trim();
                        string ansInner = ansTrimmed.StartsWith("{") && ansTrimmed.EndsWith("}")
                            ? ansTrimmed.Substring(1, ansTrimmed.Length - 2)
                            : "";
                        SendJson(stream, 200, "{\"ok\":true," + ansInner + "}");
                    }
                    client.Close();
                    return;
                }

                // 5. Answer Reply (Peer A -> Peer B)
                if (pathOnly == "/api/p2p/answer" && method == "POST")
                {
                    string hsId = ExtractJsonString(bodyStr, "handshakeId");
                    PendingHandshake pending;
                    if (pendingHandshakes.TryGetValue(hsId, out pending))
                    {
                        pending.AnswerJson = bodyStr;
                        pending.WaitEvent.Set();
                        SendJson(stream, 200, "{\"ok\":true}");
                    }
                    else
                    {
                        SendJson(stream, 404, "{\"ok\":false,\"error\":\"Handshake expired\"}");
                    }
                    client.Close();
                    return;
                }

                // 6. Static File Serving from ./dist
                string relPath = pathOnly == "/" ? "index.html" : pathOnly.TrimStart('/');
                relPath = relPath.Replace('/', Path.DirectorySeparatorChar);
                string filePath = Path.Combine(distDir, relPath);

                if (File.Exists(filePath))
                {
                    byte[] fileBytes = File.ReadAllBytes(filePath);
                    string mime = GetMimeType(Path.GetExtension(filePath));
                    string head =
                        "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: " + mime + "\r\n" +
                        "Content-Length: " + fileBytes.Length + "\r\n" +
                        "Access-Control-Allow-Origin: *\r\n\r\n";
                    byte[] hBytes = Encoding.UTF8.GetBytes(head);
                    stream.Write(hBytes, 0, hBytes.Length);
                    stream.Write(fileBytes, 0, fileBytes.Length);
                }
                else
                {
                    SendJson(stream, 404, "{\"error\":\"Not found\"}");
                }
                client.Close();
            }
            catch
            {
                try { client.Close(); } catch { }
            }
        }

        private void WriteSseEvent(PeerSession ps, string json)
        {
            try
            {
                lock (ps.SseLock)
                {
                    byte[] data = Encoding.UTF8.GetBytes("data: " + json + "\n\n");
                    ps.SseStream.Write(data, 0, data.Length);
                    ps.SseStream.Flush();
                }
            }
            catch
            {
                ps.OnJoinScreen = false;
            }
        }

        private void SendJson(Stream stream, int statusCode, string json)
        {
            byte[] body = Encoding.UTF8.GetBytes(json);
            string statusText = statusCode == 200 ? "OK" : (statusCode == 403 ? "Forbidden" : (statusCode == 204 ? "No Content" : "Error"));
            string head =
                "HTTP/1.1 " + statusCode + " " + statusText + "\r\n" +
                "Content-Type: application/json\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                "Access-Control-Allow-Headers: Content-Type\r\n\r\n";
            byte[] hBytes = Encoding.UTF8.GetBytes(head);
            stream.Write(hBytes, 0, hBytes.Length);
            if (body.Length > 0) stream.Write(body, 0, body.Length);
        }

        private string ExtractQueryParam(string query, string key)
        {
            foreach (string part in query.Split('&'))
            {
                string[] kv = part.Split('=');
                if (kv.Length == 2 && kv[0] == key) return Uri.UnescapeDataString(kv[1]);
            }
            return "";
        }

        private string ExtractJsonString(string json, string key)
        {
            string pattern = "\"" + key + "\"";
            int idx = json.IndexOf(pattern, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) return "";
            int colon = json.IndexOf(':', idx + pattern.Length);
            if (colon < 0) return "";
            int q1 = json.IndexOf('"', colon + 1);
            if (q1 < 0) return "";
            int q2 = json.IndexOf('"', q1 + 1);
            if (q2 < 0) return "";
            return json.Substring(q1 + 1, q2 - q1 - 1);
        }

        private string GetMimeType(string ext)
        {
            switch (ext.ToLowerInvariant())
            {
                case ".html": return "text/html; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".svg": return "image/svg+xml";
                case ".png": return "image/png";
                default: return "application/octet-stream";
            }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string appDir = AppDomain.CurrentDomain.BaseDirectory;
            int port = 5174;
            string distDir = Path.Combine(appDir, "dist");
            if (!Directory.Exists(distDir))
            {
                distDir = Path.Combine(Directory.GetParent(appDir).FullName, "dist");
            }

            // 1. Start the embedded zero-dependency P2P Signaling & Static Server inside this process
            EmbeddedP2PServer server = new EmbeddedP2PServer(port, distDir);
            server.Start();

            string targetUrl = "http://localhost:" + port;

            // 2. Open the native Windows Edge WebView App Window (--app mode) and wait while it runs
            Process appProc = null;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("msedge.exe", "--app=" + targetUrl + " --window-size=1160,760");
                psi.UseShellExecute = true;
                appProc = Process.Start(psi);
            }
            catch
            {
                appProc = Process.Start(targetUrl);
            }

            // Keep the embedded P2P server alive while the user is in the app
            Application.Run(new HiddenTrayContext());
        }
    }

    public class HiddenTrayContext : ApplicationContext
    {
        private NotifyIcon trayIcon;

        public HiddenTrayContext()
        {
            ContextMenu menu = new ContextMenu();
            menu.MenuItems.Add("Open LiteMeet P2P Window", (s, e) =>
            {
                try { Process.Start("msedge.exe", "--app=http://localhost:5174 --window-size=1160,760"); }
                catch { Process.Start("http://localhost:5174"); }
            });
            menu.MenuItems.Add("Exit LiteMeet P2P", (s, e) =>
            {
                trayIcon.Visible = false;
                Environment.Exit(0);
            });

            trayIcon = new NotifyIcon()
            {
                Icon = SystemIcons.Application,
                ContextMenu = menu,
                Text = "LiteMeet P2P (Active on port 5174)",
                Visible = true
            };
        }
    }
}
