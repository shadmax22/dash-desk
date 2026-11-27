/**
 * Transparent Desktop Annotation Overlay Window Controller (`overlay.html`)
 *
 * Sits transparently over the presenter's screen (`alwaysOnTop: true`).
 * - In "Click-Through Mode", mouse clicks pass right through to desktop apps (VS Code, Keynote, Browser)
 *   while remote peer pen strokes render live on top of the screen!
 * - In "Draw Mode", the presenter can also draw over their own desktop and sync strokes back to the peer.
 */

import { CanvasAnnotationEngine } from '../modules/annotation/canvasEngine.js';
import { OverlayBridge } from '../modules/annotation/overlayBridge.js';

const canvasEl = document.getElementById('desktop-overlay-canvas');
const modeBadge = document.getElementById('overlay-mode-badge');
const toggleDrawBtn = document.getElementById('btn-overlay-toggle-draw');
const clearBtn = document.getElementById('btn-overlay-clear');
const pillEl = document.getElementById('overlay-floating-pill');

let isDrawMode = false;

const bridge = new OverlayBridge();

const engine = new CanvasAnnotationEngine(canvasEl, {
  onLocalStroke: (packet) => {
    bridge.emitStrokeFromOverlay(packet);
  },
  onLocalClear: () => {
    bridge.emitClearFromOverlay();
  }
});

// Listen for incoming remote strokes forwarded from the Main Window's WebRTC DataChannel
bridge.bc.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'remote-stroke') {
    engine.renderStrokePacket(msg.packet);
  } else if (msg.type === 'remote-clear') {
    engine.clear(false);
  }
});

async function updateDrawMode(enableDraw) {
  isDrawMode = enableDraw;
  engine.setInteractive(isDrawMode);

  if (isDrawMode) {
    modeBadge.textContent = '✏️ Pen Drawing Active';
    modeBadge.classList.add('badge-draw-active');
    toggleDrawBtn.textContent = '👆 Switch to Click-Through';
    await bridge.setClickThrough(false);
  } else {
    modeBadge.textContent = '👆 Click-Through Mode';
    modeBadge.classList.remove('badge-draw-active');
    toggleDrawBtn.textContent = '✏️ Enable Pen';
    await bridge.setClickThrough(true);
  }
}

toggleDrawBtn.addEventListener('click', () => {
  updateDrawMode(!isDrawMode);
});

// Keyboard shortcut Cmd/Ctrl + Shift + D to toggle Draw Mode vs Click-Through
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    updateDrawMode(!isDrawMode);
  }
});

// Tool selection buttons (Pen, Highlighter, Eraser)
document.querySelectorAll('.pill-tool').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.pill-tool').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    engine.setTool(btn.dataset.tool);
    if (!isDrawMode) updateDrawMode(true);
  });
});

// Color swatches
document.querySelectorAll('.pill-swatch').forEach((swatch) => {
  swatch.addEventListener('click', () => {
    document.querySelectorAll('.pill-swatch').forEach((s) => s.classList.remove('active'));
    swatch.classList.add('active');
    engine.setColor(swatch.dataset.color);
    if (!isDrawMode) updateDrawMode(true);
  });
});

clearBtn.addEventListener('click', () => {
  engine.clear(true);
});

// Make the floating toolbar pill draggable across the screen
let dragOffset = null;
pillEl.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  const rect = pillEl.getBoundingClientRect();
  dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  pillEl.setPointerCapture(e.pointerId);
});

pillEl.addEventListener('pointermove', (e) => {
  if (!dragOffset) return;
  pillEl.style.left = `${Math.max(12, e.clientX - dragOffset.x)}px`;
  pillEl.style.top = `${Math.max(12, e.clientY - dragOffset.y)}px`;
  pillEl.style.transform = 'none';
});

pillEl.addEventListener('pointerup', () => {
  dragOffset = null;
});
