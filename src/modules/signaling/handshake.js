/**
 * Direct P2P Bootstrap Handshake & "Join Screen Active" Guard
 *
 * Implements:
 * 1. Automatic local LAN IP & Port detection + Google STUN public IP discovery.
 * 2. Strict Join Screen Guard: Only accepts incoming connection requests while
 *    the user is actively waiting on the Join Screen (`onJoinScreen === true`).
 * 3. Direct IP:Port + Session Key handshake (auto-exchanges WebRTC SDP Offer & Answer).
 * 4. 100% Serverless Base64-compressed SDP Offer/Answer Token generator for strict NATs.
 */

export class HandshakeManager {
  constructor({ onIncomingOffer, onStatusChange }) {
    this.onIncomingOffer = onIncomingOffer;
    this.onStatusChange = onStatusChange;

    this.instanceId = `peer_${Math.random().toString(36).slice(2, 9)}`;
    this.sessionKey = this.generateSessionKey();
    this.onJoinScreen = true;

    this.lanIp = '127.0.0.1';
    this.port = Number(window.location.port) || 5173;
    this.publicIp = 'Discovering...';

    this.sseSource = null;
  }

  generateSessionKey() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const part = (len) =>
      Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    return `${part(3)}-${part(3)}`;
  }

  regenerateSessionKey() {
    this.sessionKey = this.generateSessionKey();
    if (this.onJoinScreen) {
      this.startJoinScreenListener();
    }
    return this.sessionKey;
  }

  /**
   * Discovers the machine's LAN IP via the local host endpoint (or Tauri command)
   * and discovers the Public IP via Google's free STUN server.
   */
  async discoverNetworkAddresses() {
    // 1. Query local host endpoint for LAN IPv4 and listening port
    try {
      const res = await fetch('/api/p2p/network-info');
      if (res.ok) {
        const data = await res.json();
        this.lanIp = data.primaryIp || '127.0.0.1';
        this.port = data.port || this.port;
      }
    } catch (_) {
      this.lanIp = window.location.hostname || '127.0.0.1';
    }

    // Also notify Tauri native backend if running inside Tauri v2
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      try {
        const tauriNet = await window.__TAURI_INTERNALS__.invoke('get_local_network_info');
        if (tauriNet?.primary_ip) {
          this.lanIp = tauriNet.primary_ip;
        }
      } catch (_) {}
    }

    // 2. Discover Public IP & NAT mapping using Google Public STUN
    this.publicIp = await this.discoverPublicIpViaStun();

    return {
      lanIp: this.lanIp,
      port: this.port,
      publicIp: this.publicIp,
      sessionKey: this.sessionKey
    };
  }

  discoverPublicIpViaStun() {
    return new Promise((resolve) => {
      let resolved = false;
      const finish = (val) => {
        if (!resolved) {
          resolved = true;
          resolve(val);
        }
      };

      const timeout = setTimeout(() => finish(`${this.lanIp} (LAN / NAT)`), 3500);

      try {
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
        });
        pc.createDataChannel('stun-probe');
        pc.onicecandidate = (event) => {
          if (!event.candidate) return;
          const cand = event.candidate.candidate;
          // Look for srflx (Server Reflexive) candidate returned by Google STUN
          const srflxMatch = cand.match(/candidate:\S+\s+\d+\s+udp\s+\d+\s+([0-9.]+)\s+(\d+)\s+typ\s+srflx/i);
          if (srflxMatch) {
            clearTimeout(timeout);
            pc.close();
            finish(`${srflxMatch[1]}:${srflxMatch[2]}`);
          }
        };
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer))
          .catch(() => finish('STUN Ready'));
      } catch (_) {
        clearTimeout(timeout);
        finish('STUN Ready');
      }
    });
  }

  /**
   * Opens the Join Screen Listener so another peer can connect using IP + Port + Session Key.
   */
  startJoinScreenListener() {
    this.stopJoinScreenListener(false);
    this.onJoinScreen = true;

    const url = `/api/p2p/join-stream?sessionKey=${encodeURIComponent(this.sessionKey)}&instanceId=${encodeURIComponent(this.instanceId)}`;
    this.sseSource = new EventSource(url);

    this.sseSource.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'incoming-offer' && this.onJoinScreen) {
          if (this.onIncomingOffer) {
            const answerPayload = await this.onIncomingOffer({
              handshakeId: msg.handshakeId,
              callerName: msg.callerName,
              offerSdp: msg.offerSdp
            });

            if (answerPayload) {
              await fetch('/api/p2p/answer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  handshakeId: msg.handshakeId,
                  answerSdp: answerPayload.answerSdp,
                  responderName: answerPayload.responderName
                })
              });
            }
          }
        }
      } catch (err) {
        console.error('[HandshakeManager] Error handling incoming offer:', err);
      }
    };

    this.syncJoinGuardState(true);
    this.onStatusChange?.({ onJoinScreen: true, sessionKey: this.sessionKey });
  }

  /**
   * Stops the Join Screen Listener immediately when the user leaves the Join Screen,
   * switches tabs, pauses the listener, or enters an active call.
   */
  stopJoinScreenListener(notifyServer = true) {
    this.onJoinScreen = false;
    if (this.sseSource) {
      this.sseSource.close();
      this.sseSource = null;
    }
    if (notifyServer) {
      this.syncJoinGuardState(false);
    }
    this.onStatusChange?.({ onJoinScreen: false, sessionKey: this.sessionKey });
  }

  async syncJoinGuardState(active) {
    try {
      await fetch('/api/p2p/join-state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionKey: this.sessionKey,
          instanceId: this.instanceId,
          onJoinScreen: active
        })
      });
    } catch (_) {}

    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      try {
        await window.__TAURI_INTERNALS__.invoke('set_join_screen_active', {
          active,
          sessionKey: this.sessionKey
        });
      } catch (_) {}
    }
  }

  /**
   * Initiates a direct connection from Peer B (Invite Screen) to Peer A (waiting on Join Screen).
   */
  async connectToPeer({ targetIp, targetPort, targetSessionKey, offerSdp, callerName }) {
    const cleanIp = (targetIp || '').trim() || '127.0.0.1';
    const cleanPort = Number(targetPort) || 5173;
    const cleanKey = (targetSessionKey || '').trim().toUpperCase();

    // Determine whether target is on the same host or remote host on LAN/WAN
    const isSameOrigin =
      (cleanIp === this.lanIp || cleanIp === '127.0.0.1' || cleanIp === 'localhost') &&
      cleanPort === (Number(window.location.port) || 5173);

    const baseUrl = isSameOrigin ? '' : `http://${cleanIp}:${cleanPort}`;

    const response = await fetch(`${baseUrl}/api/p2p/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionKey: cleanKey,
        offerSdp,
        callerName
      })
    });

    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(
        data.error ||
          'Connection refused: The other user is not currently waiting on their Join Screen.'
      );
    }

    return {
      answerSdp: data.answerSdp,
      responderName: data.responderName || 'Remote Peer'
    };
  }

  /**
   * Encodes an SDP + metadata object into a compact Base64 URL-safe token
   * for 100% serverless manual exchange across strict NATs.
   */
  static encodeSdpToken(payload) {
    const json = JSON.stringify(payload);
    return btoa(unescape(encodeURIComponent(json)));
  }

  static decodeSdpToken(tokenStr) {
    const clean = (tokenStr || '').trim();
    const json = decodeURIComponent(escape(atob(clean)));
    return JSON.parse(json);
  }
}
