/**
 * LiteMeet P2P — Zero-Dependency Standalone Production Host (macOS & Windows)
 *
 * Uses ONLY built-in Node.js standard libraries (`http`, `fs`, `path`, `os`).
 * Zero `npm install` or `node_modules` required on the target machine!
 *
 * Serves:
 * 1. Pre-built static assets from `./dist` (`index.html`, `overlay.html`, JS/CSS)
 * 2. All P2P Handshake & Strict "Join Screen Active" Guard APIs (`/api/p2p/*`)
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.join(__dirname, 'dist');
const PORT = Number(process.env.LITEMEET_PORT) || 5174;

// Map of sessionKey -> { sessionKey, instanceId, onJoinScreen, sseRes, updatedAt }
const activeJoinPeers = new Map();
// Map of handshakeId -> { resolve, reject, timer }
const pendingHandshakes = new Map();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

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

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);

  // 1. Network Info API
  if (urlObj.pathname === '/api/p2p/network-info' && req.method === 'GET') {
    const ips = getLocalIpAddresses();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ips, primaryIp: ips[0].address, port: PORT }));
    return;
  }

  // 2. Join Screen SSE Stream
  if (urlObj.pathname === '/api/p2p/join-stream' && req.method === 'GET') {
    const sessionKey = (urlObj.searchParams.get('sessionKey') || '').trim().toUpperCase();
    const instanceId = urlObj.searchParams.get('instanceId') || '';

    if (!sessionKey) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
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

  // 3. Update Join Screen Guard State
  if (urlObj.pathname === '/api/p2p/join-state' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const sessionKey = (body.sessionKey || '').trim().toUpperCase();
      if (!sessionKey) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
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
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, sessionKey, onJoinScreen: Boolean(body.onJoinScreen) }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 4. Connect Offer (Peer B -> Peer A on Join Screen)
  if (urlObj.pathname === '/api/p2p/connect' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const targetKey = (body.sessionKey || '').trim().toUpperCase();
      const offerSdp = body.offerSdp;
      const callerName = body.callerName || 'Remote Peer';

      const targetPeer = activeJoinPeers.get(targetKey);
      if (!targetPeer || !targetPeer.onJoinScreen || !targetPeer.sseRes) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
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
      const answerPromise = new Promise((resolveAnswer, rejectAnswer) => {
        const timer = setTimeout(() => {
          pendingHandshakes.delete(handshakeId);
          rejectAnswer(new Error('Handshake timed out waiting for peer SDP answer.'));
        }, 12000);
        pendingHandshakes.set(handshakeId, { resolve: resolveAnswer, reject: rejectAnswer, timer });
      });

      targetPeer.sseRes.write(
        `data: ${JSON.stringify({
          type: 'incoming-offer',
          handshakeId,
          callerName,
          offerSdp
        })}\n\n`
      );

      const answerPayload = await answerPromise;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          answerSdp: answerPayload.answerSdp,
          responderName: answerPayload.responderName
        })
      );
    } catch (err) {
      res.writeHead(408, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  // 5. Answer Reply (Peer A -> Peer B)
  if (urlObj.pathname === '/api/p2p/answer' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const { handshakeId, answerSdp, responderName } = body;
      const pending = pendingHandshakes.get(handshakeId);
      if (!pending) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Handshake expired or not found' }));
        return;
      }
      clearTimeout(pending.timer);
      pendingHandshakes.delete(handshakeId);
      pending.resolve({ answerSdp, responderName });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  // 6. Serve Static Production Files from ./dist
  let safePath = path.normalize(urlObj.pathname).replace(/^(\.\.[/\\])+/, '');
  if (safePath === '/' || safePath === '\\') safePath = '/index.html';
  const filePath = path.join(DIST_DIR, safePath);

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIpAddresses();
  console.log(`\n========================================================`);
  console.log(`  LiteMeet P2P Standalone Host Running`);
  console.log(`  Local:   http://localhost:${PORT}`);
  console.log(`  Network: http://${ips[0].address}:${PORT}`);
  console.log(`========================================================\n`);
});
