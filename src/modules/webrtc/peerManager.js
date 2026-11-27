/**
 * WebRTC Peer Connection Manager (STUN-Only, Direct P2P)
 *
 * Uses Google's free public STUN servers (`stun:stun.l.google.com:19302`)
 * and bundles ICE candidates into the SDP Offer/Answer so the connection
 * forms in a single round-trip handshake without trickle-ICE complexity.
 */

export const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ]
};

export class PeerManager {
  constructor({ onRemoteStream, onConnectionStateChange, onDataChannel }) {
    this.onRemoteStream = onRemoteStream;
    this.onConnectionStateChange = onConnectionStateChange;
    this.onDataChannel = onDataChannel;

    this.pc = null;
    this.remoteStream = new MediaStream();
    this.videoSender = null;
    this.audioSender = null;
  }

  createPeerConnection(localStream) {
    this.close();
    this.remoteStream = new MediaStream();
    this.pc = new RTCPeerConnection(RTC_CONFIG);

    // Attach local audio & video tracks
    if (localStream) {
      for (const track of localStream.getTracks()) {
        const sender = this.pc.addTrack(track, localStream);
        if (track.kind === 'video') this.videoSender = sender;
        if (track.kind === 'audio') this.audioSender = sender;
      }
    }

    // Listen for incoming remote tracks
    this.pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        for (const track of event.streams[0].getTracks()) {
          if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
            this.remoteStream.addTrack(track);
          }
        }
      } else if (event.track) {
        this.remoteStream.addTrack(event.track);
      }
      this.onRemoteStream?.(this.remoteStream, event.track);
    };

    // Listen for incoming RTCDataChannel (on Receiver side)
    this.pc.ondatachannel = (event) => {
      this.onDataChannel?.(event.channel);
    };

    // Monitor connection lifecycle
    this.pc.onconnectionstatechange = () => {
      const state = this.pc?.connectionState || 'closed';
      this.onConnectionStateChange?.(state);
    };

    this.pc.oniceconnectionstatechange = () => {
      const iceState = this.pc?.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') {
        this.onConnectionStateChange?.('connected');
      } else if (iceState === 'failed' || iceState === 'disconnected') {
        this.onConnectionStateChange?.(iceState);
      }
    };

    return this.pc;
  }

  /**
   * Creates a WebRTC Offer, creates the "annotate-sync" RTCDataChannel,
   * and waits for ICE candidate gathering (up to timeoutMs) so the returned SDP
   * is self-contained.
   */
  async createBundledOffer(localStream, createChannelCallback) {
    const pc = this.createPeerConnection(localStream);

    // Caller creates the collaborative drawing & control data channel
    const channel = pc.createDataChannel('annotate-sync', {
      ordered: true
    });
    createChannelCallback?.(channel);

    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: true
    });
    await pc.setLocalDescription(offer);
    await this.waitForIceGathering(pc, 2200);

    return pc.localDescription;
  }

  /**
   * Accepts a remote Offer SDP, attaches local tracks, and generates a bundled Answer SDP.
   */
  async acceptOfferAndCreateAnswer(localStream, remoteOfferSdp) {
    const pc = this.createPeerConnection(localStream);
    await pc.setRemoteDescription(new RTCSessionDescription(remoteOfferSdp));

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.waitForIceGathering(pc, 2200);

    return pc.localDescription;
  }

  /**
   * Finalizes the handshake on the Caller side by setting the Responder's Answer SDP.
   */
  async finalizeWithAnswer(remoteAnswerSdp) {
    if (!this.pc) throw new Error('No active RTCPeerConnection');
    await this.pc.setRemoteDescription(new RTCSessionDescription(remoteAnswerSdp));
  }

  /**
   * Seamlessly swaps the outgoing video track (e.g. Camera <-> Screen Share)
   * without dropping or renegotiating the P2P connection.
   */
  async replaceVideoTrack(newVideoTrack) {
    if (!this.pc) return;
    if (this.videoSender) {
      await this.videoSender.replaceTrack(newVideoTrack);
    } else {
      const sender = this.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender) {
        this.videoSender = sender;
        await sender.replaceTrack(newVideoTrack);
      }
    }
  }

  waitForIceGathering(pc, timeoutMs = 2200) {
    if (pc.iceGatheringState === 'complete') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      }, timeoutMs);

      function check() {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', check);
          resolve();
        }
      }

      pc.addEventListener('icegatheringstatechange', check);
    });
  }

  close() {
    if (this.pc) {
      try {
        this.pc.ontrack = null;
        this.pc.ondatachannel = null;
        this.pc.onconnectionstatechange = null;
        this.pc.close();
      } catch (_) {}
      this.pc = null;
    }
    this.videoSender = null;
    this.audioSender = null;
  }
}
