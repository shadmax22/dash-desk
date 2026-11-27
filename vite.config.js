import { defineConfig } from 'vite';
import { resolve } from 'path';
import os from 'os';

/**
 * Retrieves the local LAN IPv4 addresses of this machine so the Join Screen
 * can display the exact IP for another computer to connect to.
 */
function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({ name, address: iface.address });
      }
    }
  }
  return ips.length > 0 ? ips : [{ name: 'loopback', address: '127.0.0.1' }];
}

/**
 * Lightweight P2P Signaling & "Join Screen Active" Guard Plugin.
 * Runs inside the local host process (and mirrors src-tauri/src/signaling_server.rs).
 * Only accepts incoming SDP Offers if the target peer is actively waiting on the Join Screen.
 */
function p2pHandshakeGuardPlugin() {
  // Map of sessionKey -> { instanceId, onJoinScreen, resSse, pendingAnswerResolve, hostIp, port, updatedAt }
  const activeJoinPeers = new Map();
  // Map of handshakeId -> { resolve, reject, timer }
  const pendingHandshakes = new Map();

  function parseJsonBody(req) {
    return new Promise((resolveBody, rejectBody) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 2 * 1024 * 1024) req.destroy();
      });
      req.on('end', () => {
        try {
          resolveBody(data ? JSON.parse(data) : {});
        } catch (e) {
          rejectBody(e);
        }
      });
      req.on('error', rejectBody);
    });
  }

  function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  return {
    name: 'p2p-handshake-guard',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith('/api/p2p/')) {
          return next();
        }

        setCors(res);
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        const urlObj = new URL(req.url, 'http://localhost');

        // 1. Discover machine LAN IPs & active listening port
        if (urlObj.pathname === '/api/p2p/network-info' && req.method === 'GET') {
          const ips = getLocalIpAddresses();
          const addr = server.httpServer?.address();
          const port = typeof addr === 'object' && addr ? addr.port : 5173;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ips, primaryIp: ips[0].address, port }));
          return;
        }

        // 2. SSE Stream for a Peer waiting on the Join Screen
        if (urlObj.pathname === '/api/p2p/join-stream' && req.method === 'GET') {
          const sessionKey = (urlObj.searchParams.get('sessionKey') || '').trim().toUpperCase();
          const instanceId = urlObj.searchParams.get('instanceId') || '';

          if (!sessionKey) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Missing sessionKey' }));
            return;
          }

          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': '*'
          });

          const existing = activeJoinPeers.get(sessionKey) || {};
          activeJoinPeers.set(sessionKey, {
            ...existing,
            sessionKey,
            instanceId,
            onJoinScreen: true,
            sseRes: res,
            updatedAt: Date.now()
          });

          res.write(`data: ${JSON.stringify({ type: 'registered', sessionKey, onJoinScreen: true })}\n\n`);

          req.on('close', () => {
            const current = activeJoinPeers.get(sessionKey);
            if (current && current.sseRes === res) {
              current.onJoinScreen = false;
              current.sseRes = null;
            }
          });
          return;
        }

        // 3. Update Join Screen Active State (Strict Guard enforcement)
        if (urlObj.pathname === '/api/p2p/join-state' && req.method === 'POST') {
          try {
            const body = await parseJsonBody(req);
            const sessionKey = (body.sessionKey || '').trim().toUpperCase();
            if (!sessionKey) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Missing sessionKey' }));
              return;
            }
            const peer = activeJoinPeers.get(sessionKey);
            if (peer) {
              peer.onJoinScreen = Boolean(body.onJoinScreen);
              peer.updatedAt = Date.now();
            } else {
              activeJoinPeers.set(sessionKey, {
                sessionKey,
                instanceId: body.instanceId || '',
                onJoinScreen: Boolean(body.onJoinScreen),
                sseRes: null,
                updatedAt: Date.now()
              });
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, sessionKey, onJoinScreen: Boolean(body.onJoinScreen) }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err.message }));
          }
          return;
        }

        // 4. Incoming Connection Offer from Peer B -> Peer A
        if (urlObj.pathname === '/api/p2p/connect' && req.method === 'POST') {
          try {
            const body = await parseJsonBody(req);
            const targetKey = (body.sessionKey || '').trim().toUpperCase();
            const offerSdp = body.offerSdp;
            const callerName = body.callerName || 'Remote Peer';

            const targetPeer = activeJoinPeers.get(targetKey);

            // STRICT GUARD: Target must exist AND currently be waiting on the Join Screen
            if (!targetPeer || !targetPeer.onJoinScreen || !targetPeer.sseRes) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  ok: false,
                  code: 'PEER_NOT_ON_JOIN_SCREEN',
                  error:
                    'Connection rejected: The other user is NOT currently on the Join Screen (or the Session Key is invalid).'
                })
              );
              return;
            }

            const handshakeId = `hs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

            // Wait up to 12 seconds for Peer A's browser/WebView to compute the WebRTC SDP Answer + STUN ICE
            const answerPromise = new Promise((resolveAnswer, rejectAnswer) => {
              const timer = setTimeout(() => {
                pendingHandshakes.delete(handshakeId);
                rejectAnswer(new Error('Handshake timed out waiting for peer SDP answer.'));
              }, 12000);
              pendingHandshakes.set(handshakeId, { resolve: resolveAnswer, reject: rejectAnswer, timer });
            });

            // Push Offer immediately to Peer A's Join Screen via SSE
            targetPeer.sseRes.write(
              `data: ${JSON.stringify({
                type: 'incoming-offer',
                handshakeId,
                callerName,
                offerSdp
              })}\n\n`
            );

            const answerPayload = await answerPromise;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, answerSdp: answerPayload.answerSdp, responderName: answerPayload.responderName }));
          } catch (err) {
            res.statusCode = 408;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
          return;
        }

        // 5. Peer A replies with its generated WebRTC SDP Answer
        if (urlObj.pathname === '/api/p2p/answer' && req.method === 'POST') {
          try {
            const body = await parseJsonBody(req);
            const { handshakeId, answerSdp, responderName } = body;
            const pending = pendingHandshakes.get(handshakeId);
            if (!pending) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: false, error: 'Handshake expired or not found' }));
              return;
            }
            clearTimeout(pending.timer);
            pendingHandshakes.delete(handshakeId);
            pending.resolve({ answerSdp, responderName });

            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
          return;
        }

        next();
      });
    }
  };
}

export default defineConfig({
  plugins: [p2pHandshakeGuardPlugin()],
  clearScreen: false,
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        overlay: resolve(__dirname, 'overlay.html')
      }
    }
  }
});
