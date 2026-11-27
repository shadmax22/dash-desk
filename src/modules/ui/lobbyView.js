/**
 * Meeting Lobby UI Controller
 *
 * Manages:
 * - Main Stage (Remote Peer Camera OR Shared Screen Video)
 * - Draggable Picture-in-Picture (PiP) Local Camera preview
 * - Collaborative Pen Drawing Canvas overlaid directly over the shared screen / stage
 * - Floating Pen Annotation Toolbar (Pen, Highlighter, Eraser, Color Palette, Size, Clear)
 * - Bottom Dock Controls (Mic Mute, Camera On/Off, Share Screen, Draw/Annotate, Leave Call)
 */

import { CanvasAnnotationEngine } from '../annotation/canvasEngine.js';

export class LobbyViewController {
  constructor({
    mediaManager,
    overlayBridge,
    onToggleScreenShare,
    onLocalStroke,
    onLocalClear,
    onSyncPeerState,
    onLeaveCall
  }) {
    this.media = mediaManager;
    this.overlayBridge = overlayBridge;
    this.onToggleScreenShare = onToggleScreenShare;
    this.onLocalStroke = onLocalStroke;
    this.onLocalClear = onLocalClear;
    this.onSyncPeerState = onSyncPeerState;
    this.onLeaveCall = onLeaveCall;

    // DOM Elements
    this.screenEl = document.getElementById('screen-lobby');
    this.peerNameEl = document.getElementById('lobby-peer-name');
    this.statsPillEl = document.getElementById('lobby-connection-stats');
    this.screenBadgeEl = document.getElementById('lobby-screen-status');

    this.remoteVideo = document.getElementById('remote-main-video');
    this.remotePlaceholder = document.getElementById('remote-video-placeholder');
    this.localPipVideo = document.getElementById('local-pip-video');
    this.pipTile = document.getElementById('pip-local-tile');

    this.canvasEl = document.getElementById('stage-annotation-canvas');
    this.annotationToolbar = document.getElementById('annotation-toolbar');

    this.btnMic = document.getElementById('btn-lobby-mic');
    this.btnCam = document.getElementById('btn-lobby-cam');
    this.btnScreen = document.getElementById('btn-lobby-screen');
    this.btnDraw = document.getElementById('btn-lobby-draw');
    this.btnLeave = document.getElementById('btn-lobby-leave');
    this.btnPopoutOverlay = document.getElementById('btn-popout-overlay');

    this.isDrawEnabled = false;

    this.canvasEngine = new CanvasAnnotationEngine(this.canvasEl, {
      onLocalStroke: (packet) => {
        this.onLocalStroke?.(packet);
      },
      onLocalClear: () => {
        this.onLocalClear?.();
      }
    });

    this.bindEvents();
    this.initDraggablePip();
  }

  bindEvents() {
    // 1. Microphone Toggle
    this.btnMic.addEventListener('click', () => {
      const enabled = this.media.toggleMic();
      this.updateMicButton(enabled);
      this.onSyncPeerState?.();
    });

    // 2. Camera Toggle
    this.btnCam.addEventListener('click', () => {
      const enabled = this.media.toggleCamera();
      this.updateCamButton(enabled);
      this.onSyncPeerState?.();
    });

    // 3. Screen Share Toggle
    this.btnScreen.addEventListener('click', async () => {
      await this.onToggleScreenShare?.();
    });

    // 4. Pen / Draw Over Screen Toggle
    this.btnDraw.addEventListener('click', () => {
      this.toggleDrawMode(!this.isDrawEnabled);
    });

    // 5. Pop-out Transparent Desktop Overlay Window
    this.btnPopoutOverlay.addEventListener('click', () => {
      this.overlayBridge.showOverlayWindow(true);
    });

    // 6. Leave Call
    this.btnLeave.addEventListener('click', () => {
      this.onLeaveCall?.();
    });

    // Annotation Toolbar: Tools (Pen, Highlighter, Eraser)
    this.annotationToolbar.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.annotationToolbar
          .querySelectorAll('.tool-btn[data-tool]')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.canvasEngine.setTool(btn.dataset.tool);
      });
    });

    // Annotation Toolbar: Colors
    document.querySelectorAll('#color-palette .color-swatch').forEach((swatch) => {
      swatch.addEventListener('click', () => {
        document.querySelectorAll('#color-palette .color-swatch').forEach((s) => s.classList.remove('active'));
        swatch.classList.add('active');
        this.canvasEngine.setColor(swatch.dataset.color);
      });
    });

    // Annotation Toolbar: Stroke Size
    const sizeSlider = document.getElementById('stroke-size-slider');
    sizeSlider.addEventListener('input', (e) => {
      this.canvasEngine.setSize(Number(e.target.value));
    });

    // Annotation Toolbar: Clear Canvas
    document.getElementById('btn-clear-canvas').addEventListener('click', () => {
      this.canvasEngine.clear(true);
    });
  }

  initDraggablePip() {
    let offset = null;
    this.pipTile.addEventListener('pointerdown', (e) => {
      const rect = this.pipTile.getBoundingClientRect();
      const parentRect = this.pipTile.parentElement.getBoundingClientRect();
      offset = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        parentLeft: parentRect.left,
        parentTop: parentRect.top,
        maxW: parentRect.width - rect.width,
        maxH: parentRect.height - rect.height
      };
      this.pipTile.setPointerCapture(e.pointerId);
    });

    this.pipTile.addEventListener('pointermove', (e) => {
      if (!offset) return;
      const newLeft = Math.max(12, Math.min(offset.maxW - 12, e.clientX - offset.parentLeft - offset.x));
      const newTop = Math.max(12, Math.min(offset.maxH - 12, e.clientY - offset.parentTop - offset.y));
      this.pipTile.style.left = `${newLeft}px`;
      this.pipTile.style.top = `${newTop}px`;
      this.pipTile.style.right = 'auto';
      this.pipTile.style.bottom = 'auto';
    });

    this.pipTile.addEventListener('pointerup', () => {
      offset = null;
    });
  }

  toggleDrawMode(enable) {
    this.isDrawEnabled = Boolean(enable);
    this.canvasEngine.setInteractive(this.isDrawEnabled);
    this.btnDraw.classList.toggle('active-highlight', this.isDrawEnabled);
    this.annotationToolbar.classList.toggle('hidden', !this.isDrawEnabled);
    document.getElementById('label-lobby-draw').textContent = this.isDrawEnabled ? 'Drawing On' : 'Draw / Pen';
  }

  updateMicButton(enabled) {
    this.btnMic.classList.toggle('active', enabled);
    this.btnMic.classList.toggle('muted-btn', !enabled);
    document.getElementById('label-lobby-mic').textContent = enabled ? 'Mute' : 'Unmute';
  }

  updateCamButton(enabled) {
    this.btnCam.classList.toggle('active', enabled);
    this.btnCam.classList.toggle('muted-btn', !enabled);
    document.getElementById('label-lobby-cam').textContent = enabled ? 'Camera' : 'Cam Off';
  }

  updateScreenShareState(isLocalSharing, isRemoteSharing = false) {
    this.btnScreen.classList.toggle('active-screen', isLocalSharing);
    document.getElementById('label-lobby-screen').textContent = isLocalSharing ? 'Stop Share' : 'Share Screen';

    const anySharing = isLocalSharing || isRemoteSharing;
    this.screenBadgeEl.classList.toggle('hidden', !anySharing);
    if (isLocalSharing) {
      this.screenBadgeEl.textContent = '🖥️ You are Sharing Screen (Peer Can Draw Over Your Screen)';
    } else if (isRemoteSharing) {
      this.screenBadgeEl.textContent = '🖥️ Viewing Peer Shared Screen (Click Draw/Pen to Annotate)';
      // Automatically open the Pen Toolbar when remote peer shares their screen!
      this.toggleDrawMode(true);
    }
  }

  attachLocalStream(stream) {
    this.localPipVideo.srcObject = stream;
  }

  attachRemoteStream(stream) {
    this.remoteVideo.srcObject = stream;
    this.remoteVideo.play().catch(() => {});
  }

  renderRemoteStroke(packet) {
    this.canvasEngine.renderStrokePacket(packet);
  }

  clearCanvas(emitLocal = false) {
    this.canvasEngine.clear(emitLocal);
  }

  setPeerInfo({ peerName, connectionState }) {
    if (peerName) {
      this.peerNameEl.textContent = peerName;
      const initials = peerName
        .split(' ')
        .map((w) => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);
      document.getElementById('remote-avatar-initials').textContent = initials || 'P2';
    }
    if (connectionState) {
      this.statsPillEl.textContent =
        connectionState === 'connected' ? '🟢 P2P Direct (STUN Encrypted)' : `Status: ${connectionState}`;
    }
  }

  updateRemotePeerMediaState({ isScreenSharing, camEnabled, displayName }) {
    if (displayName) {
      this.setPeerInfo({ peerName: displayName });
    }
    this.updateScreenShareState(this.media.isScreenSharing, Boolean(isScreenSharing));
    const showPlaceholder = !camEnabled && !isScreenSharing;
    this.remotePlaceholder.classList.toggle('hidden', !showPlaceholder);
  }

  show({ peerName }) {
    this.screenEl.classList.remove('hidden');
    this.setPeerInfo({ peerName: peerName || 'Connected Peer', connectionState: 'connected' });
    this.updateMicButton(this.media.micEnabled);
    this.updateCamButton(this.media.camEnabled);
    this.attachLocalStream(this.media.localStream);
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 80);
  }

  hide() {
    this.screenEl.classList.add('hidden');
    this.toggleDrawMode(false);
    this.clearCanvas(false);
  }
}
