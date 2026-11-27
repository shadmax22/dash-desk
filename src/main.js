/**
 * LiteMeet P2P — Main Application Entry & State Coordinator
 *
 * Orchestrates the 4 core subsystems defined in `docs/architecture.md`:
 * 1. `HandshakeManager` (Direct IP/Port/SessionKey connection + Strict Join Screen Active Guard)
 * 2. `PeerManager` & `MediaManager` (WebRTC STUN-only P2P Voice, Camera, and Screen Sharing)
 * 3. `DataChannelManager` & `OverlayBridge` (Real-time <10ms vector pen drawing over shared screen)
 * 4. `JoinViewController` & `LobbyViewController` (Join Screen & Meeting Lobby UIs)
 */

import { HandshakeManager } from './modules/signaling/handshake.js';
import { PeerManager } from './modules/webrtc/peerManager.js';
import { MediaManager } from './modules/webrtc/mediaManager.js';
import { DataChannelManager } from './modules/webrtc/dataChannel.js';
import { OverlayBridge } from './modules/annotation/overlayBridge.js';
import { JoinViewController } from './modules/ui/joinView.js';
import { LobbyViewController } from './modules/ui/lobbyView.js';

class LiteMeetApp {
  constructor() {
    this.remotePeerName = 'Remote Peer';
    this.inLobby = false;

    // 1. Initialize Overlay Bridge (Syncs main WebRTC window with Transparent Desktop Overlay)
    this.overlayBridge = new OverlayBridge({
      onOverlayStroke: (packet) => {
        this.lobbyView.renderRemoteStroke(packet);
        this.dataChannel.sendStroke(packet);
      },
      onOverlayClear: () => {
        this.lobbyView.clearCanvas(false);
        this.dataChannel.sendClear();
      }
    });

    // 2. Initialize WebRTC DataChannel Manager ("annotate-sync")
    this.dataChannel = new DataChannelManager({
      onChannelOpen: () => {
        this.broadcastLocalState();
      },
      onStrokePacket: (packet) => {
        // Render incoming remote stroke both on the in-app stage AND on the transparent desktop overlay!
        this.lobbyView.renderRemoteStroke(packet);
        this.overlayBridge.forwardStrokeToOverlay(packet);
      },
      onClearCanvas: () => {
        this.lobbyView.clearCanvas(false);
        this.overlayBridge.forwardClearToOverlay();
      },
      onPeerStateUpdate: (statePacket) => {
        this.lobbyView.updateRemotePeerMediaState(statePacket);
      }
    });

    // 3. Initialize Camera, Mic & Screen Share Media Manager
    this.media = new MediaManager({
      onAudioLevel: (pct) => {
        if (!this.inLobby) {
          this.joinView?.updateMicLevel(pct);
        }
      },
      onScreenShareEnded: async () => {
        const camTrack = this.media.getCameraVideoTrack();
        if (camTrack) {
          await this.peer.replaceVideoTrack(camTrack);
        }
        this.lobbyView.attachLocalStream(this.media.localStream);
        this.lobbyView.updateScreenShareState(false);
        await this.overlayBridge.hideOverlayWindow();
        this.broadcastLocalState();
      }
    });

    // 4. Initialize WebRTC PeerConnection Manager (Google Public STUN)
    this.peer = new PeerManager({
      onRemoteStream: (stream) => {
        this.lobbyView.attachRemoteStream(stream);
      },
      onDataChannel: (channel) => {
        this.dataChannel.attachChannel(channel);
      },
      onConnectionStateChange: (state) => {
        this.lobbyView.setPeerInfo({ connectionState: state });
        if (state === 'connected' && !this.inLobby) {
          this.enterLobby(this.remotePeerName);
        }
      }
    });

    // 5. Initialize Signaling Handshake & Strict "Join Screen Active" Guard
    this.handshake = new HandshakeManager({
      onStatusChange: (status) => {
        this.joinView?.updateGuardStatus(status);
      },
      onIncomingOffer: async ({ callerName, offerSdp }) => {
        // Guard Verification: Only answer if user is currently on the Join Screen and not in a call
        if (!this.handshake.onJoinScreen || this.inLobby) {
          return null;
        }
        this.remotePeerName = callerName || 'Remote Peer';
        const answerSdp = await this.peer.acceptOfferAndCreateAnswer(
          this.media.localStream,
          offerSdp
        );
        this.enterLobby(this.remotePeerName);
        return {
          answerSdp,
          responderName: this.joinView.getDisplayName()
        };
      }
    });

    // 6. Initialize UI Views
    this.joinView = new JoinViewController({
      handshakeManager: this.handshake,
      mediaManager: this.media,
      onInitiateConnect: (params) => this.handleInitiateConnect(params),
      onGenerateManualOffer: (callerName) => this.handleGenerateManualOffer(callerName),
      onAcceptManualOffer: (rawOffer, responderName) => this.handleAcceptManualOffer(rawOffer, responderName),
      onFinalizeManualAnswer: (rawAnswer) => this.handleFinalizeManualAnswer(rawAnswer)
    });

    this.lobbyView = new LobbyViewController({
      mediaManager: this.media,
      overlayBridge: this.overlayBridge,
      onToggleScreenShare: () => this.handleToggleScreenShare(),
      onLocalStroke: (packet) => {
        this.dataChannel.sendStroke(packet);
        this.overlayBridge.forwardStrokeToOverlay(packet);
      },
      onLocalClear: () => {
        this.dataChannel.sendClear();
        this.overlayBridge.forwardClearToOverlay();
      },
      onSyncPeerState: () => this.broadcastLocalState(),
      onLeaveCall: () => this.leaveLobby()
    });
  }

  async bootstrap() {
    // 1. Initialize Camera & Mic preview
    const { stream, isFallback } = await this.media.initLocalMedia();
    this.joinView.attachPreviewStream(stream, isFallback);

    // 2. Discover Local LAN IP, Port & Google STUN Public IP
    const netInfo = await this.handshake.discoverNetworkAddresses();
    this.joinView.updateNetworkInfo(netInfo);

    // 3. Start Join Screen Listener (since user starts on Join Screen Tab 1)
    this.handshake.startJoinScreenListener();

    // 4. Check if opened with quick-test URL parameters
    this.joinView.checkUrlAutoConnectParams();
  }

  /**
   * Direct IP + Port + Session Key connection flow (Peer B -> Peer A on Join Screen)
   */
  async handleInitiateConnect({ targetIp, targetPort, targetSessionKey, callerName }) {
    const offerSdp = await this.peer.createBundledOffer(this.media.localStream, (channel) => {
      this.dataChannel.attachChannel(channel);
    });

    const { answerSdp, responderName } = await this.handshake.connectToPeer({
      targetIp,
      targetPort,
      targetSessionKey,
      offerSdp,
      callerName
    });

    this.remotePeerName = responderName || 'Remote Peer';
    await this.peer.finalizeWithAnswer(answerSdp);
    this.enterLobby(this.remotePeerName);
  }

  /**
   * Serverless STUN SDP Token Fallback (for strict symmetric router firewalls)
   */
  async handleGenerateManualOffer(callerName) {
    const offerSdp = await this.peer.createBundledOffer(this.media.localStream, (channel) => {
      this.dataChannel.attachChannel(channel);
    });
    return HandshakeManager.encodeSdpToken({
      type: 'offer',
      name: callerName,
      sdp: offerSdp
    });
  }

  async handleAcceptManualOffer(rawOfferToken, responderName) {
    const decoded = HandshakeManager.decodeSdpToken(rawOfferToken);
    if (!decoded?.sdp) throw new Error('Malformed Offer Token');
    this.remotePeerName = decoded.name || 'Remote Peer';

    const answerSdp = await this.peer.acceptOfferAndCreateAnswer(
      this.media.localStream,
      decoded.sdp
    );
    this.enterLobby(this.remotePeerName);

    return HandshakeManager.encodeSdpToken({
      type: 'answer',
      name: responderName,
      sdp: answerSdp
    });
  }

  async handleFinalizeManualAnswer(rawAnswerToken) {
    const decoded = HandshakeManager.decodeSdpToken(rawAnswerToken);
    if (!decoded?.sdp) throw new Error('Malformed Answer Token');
    this.remotePeerName = decoded.name || 'Remote Peer';

    await this.peer.finalizeWithAnswer(decoded.sdp);
    this.enterLobby(this.remotePeerName);
  }

  /**
   * Toggles Screen Sharing & Transparent Desktop Annotation Overlay
   */
  async handleToggleScreenShare() {
    if (!this.media.isScreenSharing) {
      try {
        const screenTrack = await this.media.startScreenShare();
        await this.peer.replaceVideoTrack(screenTrack);
        this.lobbyView.attachLocalStream(this.media.screenStream);
        this.lobbyView.updateScreenShareState(true);

        // Spawn the Transparent Desktop Overlay Window (in Click-Through mode by default)
        await this.overlayBridge.showOverlayWindow(true);
        this.broadcastLocalState();
      } catch (err) {
        console.warn('[LiteMeet] Screen share cancelled or unsupported:', err.message);
      }
    } else {
      const camTrack = this.media.stopScreenShare();
      if (camTrack) {
        await this.peer.replaceVideoTrack(camTrack);
      }
      this.lobbyView.attachLocalStream(this.media.localStream);
      this.lobbyView.updateScreenShareState(false);
      await this.overlayBridge.hideOverlayWindow();
      this.broadcastLocalState();
    }
  }

  broadcastLocalState() {
    this.dataChannel.sendPeerState({
      isScreenSharing: this.media.isScreenSharing,
      camEnabled: this.media.camEnabled,
      micEnabled: this.media.micEnabled,
      displayName: this.joinView.getDisplayName()
    });
  }

  enterLobby(peerName) {
    if (this.inLobby) return;
    this.inLobby = true;
    this.joinView.hide();
    this.lobbyView.show({ peerName });
  }

  async leaveLobby() {
    if (this.media.isScreenSharing) {
      this.media.stopScreenShare();
    }
    await this.overlayBridge.hideOverlayWindow();
    this.dataChannel.close();
    this.peer.close();

    this.inLobby = false;
    this.lobbyView.hide();
    this.joinView.show();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new LiteMeetApp();
  app.bootstrap();
});
