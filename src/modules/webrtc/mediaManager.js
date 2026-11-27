/**
 * Camera, Microphone, & Screen Share Media Manager
 *
 * Handles:
 * - Hardware camera & microphone capture (`getUserMedia`) with echo cancellation
 * - Real-time microphone level meter via Web Audio API
 * - Automatic synthetic video/audio fallback stream when running on a headless or camera-less environment
 * - High-FPS Screen Sharing (`getDisplayMedia`) and track switching
 */

export class MediaManager {
  constructor({ onAudioLevel, onScreenShareEnded }) {
    this.onAudioLevel = onAudioLevel;
    this.onScreenShareEnded = onScreenShareEnded;

    this.localStream = null;
    this.screenStream = null;

    this.micEnabled = true;
    this.camEnabled = true;
    this.isScreenSharing = false;
    this.usingFallbackStream = false;

    this.audioCtx = null;
    this.analyserTimer = null;
    this.fallbackTimer = null;
  }

  async initLocalMedia() {
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      this.usingFallbackStream = false;
      this.startAudioMeter(this.localStream);
      return { stream: this.localStream, isFallback: false };
    } catch (err) {
      // If camera/mic permission is denied or device is unavailable, generate a live canvas/audio stream
      // so P2P WebRTC track negotiation and screen annotation work without interruption.
      console.warn('[MediaManager] Hardware camera/mic unavailable, using live synthetic stream:', err.message);
      this.localStream = this.createSyntheticMediaStream();
      this.usingFallbackStream = true;
      return { stream: this.localStream, isFallback: true };
    }
  }

  createSyntheticMediaStream() {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 540;
    const ctx = canvas.getContext('2d');

    let tick = 0;
    if (this.fallbackTimer) clearInterval(this.fallbackTimer);
    this.fallbackTimer = setInterval(() => {
      tick += 0.04;
      const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(1, '#1e1b4b');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Animated subtle pulse circle
      const cx = canvas.width / 2;
      const cy = canvas.height / 2 - 15;
      const r = 62 + Math.sin(tick) * 6;

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 26px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LIVE P2P STREAM', cx, cy + 8);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '16px monospace';
      ctx.fillText(`WebRTC Active • ${new Date().toLocaleTimeString()}`, cx, cy + 105);
    }, 66);

    const videoStream = canvas.captureStream(15);

    // Create a silent WebAudio track so WebRTC negotiates both audio and video transceivers
    const tracks = [...videoStream.getVideoTracks()];
    try {
      const ctxAudio = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ctxAudio.createMediaStreamDestination();
      const osc = ctxAudio.createOscillator();
      const gain = ctxAudio.createGain();
      gain.gain.value = 0.0001;
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      tracks.push(...dest.stream.getAudioTracks());
    } catch (_) {}

    return new MediaStream(tracks);
  }

  startAudioMeter(stream) {
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) return;

    try {
      this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const source = this.audioCtx.createMediaStreamSource(stream);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      if (this.analyserTimer) clearInterval(this.analyserTimer);

      this.analyserTimer = setInterval(() => {
        if (!this.micEnabled) {
          this.onAudioLevel?.(0);
          return;
        }
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        const pct = Math.min(100, Math.round((avg / 90) * 100));
        this.onAudioLevel?.(pct);
      }, 90);
    } catch (_) {}
  }

  toggleMic(forceState) {
    this.micEnabled = typeof forceState === 'boolean' ? forceState : !this.micEnabled;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = this.micEnabled;
      }
    }
    return this.micEnabled;
  }

  toggleCamera(forceState) {
    this.camEnabled = typeof forceState === 'boolean' ? forceState : !this.camEnabled;
    if (this.localStream) {
      for (const track of this.localStream.getVideoTracks()) {
        track.enabled = this.camEnabled;
      }
    }
    return this.camEnabled;
  }

  /**
   * Starts native screen sharing (`getDisplayMedia`) and binds the stop listener.
   */
  async startScreenShare() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('Screen sharing (getDisplayMedia) is not supported in this context.');
    }

    this.screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 60, max: 60 },
        cursor: 'always'
      },
      audio: true
    });

    const screenTrack = this.screenStream.getVideoTracks()[0];
    this.isScreenSharing = true;

    screenTrack.onended = () => {
      this.stopScreenShare();
      this.onScreenShareEnded?.();
    };

    return screenTrack;
  }

  stopScreenShare() {
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) {
        track.stop();
      }
      this.screenStream = null;
    }
    this.isScreenSharing = false;
    return this.localStream?.getVideoTracks()[0] || null;
  }

  getCameraVideoTrack() {
    return this.localStream?.getVideoTracks()[0] || null;
  }
}
