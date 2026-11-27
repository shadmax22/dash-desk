/**
 * Desktop Annotation Overlay Bridge
 *
 * Synchronizes pen drawing packets in real time between:
 * 1. The Main Meeting Window (`index.html`) connected via WebRTC `RTCDataChannel`
 * 2. The Transparent Desktop Overlay Window (`overlay.html`) via `BroadcastChannel` + Tauri Window Manager
 */

export class OverlayBridge {
  constructor({ onOverlayStroke, onOverlayClear } = {}) {
    this.onOverlayStroke = onOverlayStroke;
    this.onOverlayClear = onOverlayClear;
    this.popupWindow = null;

    this.bc = new BroadcastChannel('litemeet-desktop-overlay-sync');
    this.bc.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'overlay-local-stroke') {
        this.onOverlayStroke?.(msg.packet);
      } else if (msg.type === 'overlay-local-clear') {
        this.onOverlayClear?.();
      }
    };
  }

  /**
   * Forwards an incoming remote WebRTC stroke (or main-window stroke) to the
   * Transparent Desktop Overlay Window so it appears live on the presenter's screen.
   */
  forwardStrokeToOverlay(packet) {
    this.bc.postMessage({
      type: 'remote-stroke',
      packet
    });
  }

  forwardClearToOverlay() {
    this.bc.postMessage({
      type: 'remote-clear'
    });
  }

  /**
   * Emits a stroke drawn directly on the Transparent Desktop Overlay back to the Main Window
   * so it gets transmitted over the WebRTC `RTCDataChannel` to the remote peer.
   */
  emitStrokeFromOverlay(packet) {
    this.bc.postMessage({
      type: 'overlay-local-stroke',
      packet
    });
  }

  emitClearFromOverlay() {
    this.bc.postMessage({
      type: 'overlay-local-clear'
    });
  }

  /**
   * Opens / Shows the Transparent Desktop Overlay Window.
   * - Inside Tauri v2: Invokes native Rust `show_annotation_overlay` (fullscreen transparent always-on-top with click-through).
   * - Inside Browser Dev Mode: Opens `overlay.html` as a floating pop-out overlay window.
   */
  async showOverlayWindow(clickThrough = true) {
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      try {
        await window.__TAURI_INTERNALS__.invoke('show_annotation_overlay', {
          clickThrough
        });
        return;
      } catch (err) {
        console.warn('[OverlayBridge] Tauri invoke fallback:', err);
      }
    }

    // Browser development mode pop-out window
    if (!this.popupWindow || this.popupWindow.closed) {
      const width = Math.min(window.screen.availWidth, 1280);
      const height = Math.min(window.screen.availHeight, 800);
      this.popupWindow = window.open(
        '/overlay.html',
        'LiteMeetDesktopOverlay',
        `width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no`
      );
    } else {
      this.popupWindow.focus();
    }
  }

  async hideOverlayWindow() {
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      try {
        await window.__TAURI_INTERNALS__.invoke('hide_annotation_overlay');
        return;
      } catch (_) {}
    }

    if (this.popupWindow && !this.popupWindow.closed) {
      this.popupWindow.close();
      this.popupWindow = null;
    }
  }

  async setClickThrough(ignoreCursor) {
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      try {
        await window.__TAURI_INTERNALS__.invoke('set_overlay_click_through', {
          ignoreCursor
        });
      } catch (_) {}
    }
  }
}
