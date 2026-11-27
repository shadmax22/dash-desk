/**
 * WebRTC RTCDataChannel Manager ("annotate-sync")
 *
 * Handles ultra-low-latency (<10ms) peer-to-peer transmission of:
 * 1. Normalized Pen Drawing Vector Coordinates (`0.0` to `1.0`)
 * 2. Canvas Clear commands
 * 3. Screen-Share active state notifications (so the viewer & presenter overlays stay synced)
 * 4. Camera / Mic metadata updates
 */

export class DataChannelManager {
  constructor({ onStrokePacket, onClearCanvas, onPeerStateUpdate, onChannelOpen }) {
    this.onStrokePacket = onStrokePacket;
    this.onClearCanvas = onClearCanvas;
    this.onPeerStateUpdate = onPeerStateUpdate;
    this.onChannelOpen = onChannelOpen;

    this.channel = null;
  }

  attachChannel(channel) {
    this.channel = channel;

    this.channel.onopen = () => {
      this.onChannelOpen?.();
    };

    this.channel.onmessage = (event) => {
      try {
        const packet = JSON.parse(event.data);
        switch (packet.t) {
          case 'stroke':
            this.onStrokePacket?.(packet);
            break;
          case 'clear':
            this.onClearCanvas?.(packet);
            break;
          case 'peer-state':
            this.onPeerStateUpdate?.(packet);
            break;
          default:
            break;
        }
      } catch (err) {
        console.error('[DataChannel] Failed to parse packet:', err);
      }
    };
  }

  send(packet) {
    if (this.channel && this.channel.readyState === 'open') {
      this.channel.send(JSON.stringify(packet));
      return true;
    }
    return false;
  }

  sendStroke({ id, phase, x, y, color, size, tool }) {
    return this.send({
      t: 'stroke',
      id,
      phase,
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      color,
      size,
      tool
    });
  }

  sendClear() {
    return this.send({ t: 'clear', ts: Date.now() });
  }

  sendPeerState({ isScreenSharing, camEnabled, micEnabled, displayName }) {
    return this.send({
      t: 'peer-state',
      isScreenSharing,
      camEnabled,
      micEnabled,
      displayName
    });
  }

  close() {
    if (this.channel) {
      try {
        this.channel.close();
      } catch (_) {}
      this.channel = null;
    }
  }
}
