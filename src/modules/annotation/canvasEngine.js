/**
 * High-DPI 2D HTML5 Canvas Pen & Annotation Engine
 *
 * Uses normalized coordinates (x: 0.0 -> 1.0, y: 0.0 -> 1.0) so strokes drawn
 * on a 1080p Windows window map accurately onto a 4K Mac Retina desktop overlay.
 * Supports:
 * - Smooth quadratic curve interpolation
 * - Pen, Highlighter (translucent), and Eraser (`destination-out`) tools
 * - Both local pointer drawing and simultaneous remote peer stroke streams
 */

export class CanvasAnnotationEngine {
  constructor(canvasElement, { onLocalStroke, onLocalClear } = {}) {
    this.canvas = canvasElement;
    this.ctx = this.canvas.getContext('2d');
    this.onLocalStroke = onLocalStroke;
    this.onLocalClear = onLocalClear;

    this.interactive = false;
    this.currentTool = 'pen'; // 'pen' | 'highlighter' | 'eraser'
    this.currentColor = '#FF3B30';
    this.currentSize = 4;

    this.isDrawing = false;
    this.activeStrokeId = null;

    // Map of strokeId -> { lastX, lastY, tool, color, size }
    this.activeStrokes = new Map();

    this.initResizeObserver();
    this.bindPointerEvents();
  }

  initResizeObserver() {
    const resize = () => {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const dpr = window.devicePixelRatio || 1;
      // Preserve existing bitmap before resizing
      let snapshot = null;
      if (this.canvas.width > 0 && this.canvas.height > 0) {
        snapshot = document.createElement('canvas');
        snapshot.width = this.canvas.width;
        snapshot.height = this.canvas.height;
        snapshot.getContext('2d').drawImage(this.canvas, 0, 0);
      }

      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (snapshot) {
        this.ctx.drawImage(snapshot, 0, 0, rect.width, rect.height);
      }
    };

    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(this.canvas);
    window.addEventListener('resize', resize);
    setTimeout(resize, 50);
  }

  setInteractive(enabled) {
    this.interactive = Boolean(enabled);
    this.canvas.style.pointerEvents = this.interactive ? 'auto' : 'none';
    this.canvas.classList.toggle('canvas-active', this.interactive);
  }

  setTool(tool) {
    this.currentTool = tool;
  }

  setColor(color) {
    this.currentColor = color;
  }

  setSize(size) {
    this.currentSize = Number(size) || 4;
  }

  bindPointerEvents() {
    const getNormCoords = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / (rect.height || 1)));
      return { x, y };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.interactive) return;
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);

      this.isDrawing = true;
      this.activeStrokeId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const { x, y } = getNormCoords(e);

      const packet = {
        id: this.activeStrokeId,
        phase: 'start',
        x,
        y,
        color: this.currentColor,
        size: this.currentSize,
        tool: this.currentTool
      };

      this.renderStrokePacket(packet);
      this.onLocalStroke?.(packet);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.interactive || !this.isDrawing || !this.activeStrokeId) return;
      e.preventDefault();

      const { x, y } = getNormCoords(e);
      const packet = {
        id: this.activeStrokeId,
        phase: 'move',
        x,
        y,
        color: this.currentColor,
        size: this.currentSize,
        tool: this.currentTool
      };

      this.renderStrokePacket(packet);
      this.onLocalStroke?.(packet);
    });

    const endStroke = (e) => {
      if (!this.isDrawing || !this.activeStrokeId) return;
      const { x, y } = getNormCoords(e);
      const packet = {
        id: this.activeStrokeId,
        phase: 'end',
        x,
        y,
        color: this.currentColor,
        size: this.currentSize,
        tool: this.currentTool
      };

      this.renderStrokePacket(packet);
      this.onLocalStroke?.(packet);

      this.isDrawing = false;
      this.activeStrokeId = null;
    };

    this.canvas.addEventListener('pointerup', endStroke);
    this.canvas.addEventListener('pointercancel', endStroke);
  }

  /**
   * Renders an incoming or local normalized stroke packet (`x: 0..1, y: 0..1`)
   * onto the canvas at its current physical pixel dimensions.
   */
  renderStrokePacket(packet) {
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width || this.canvas.width;
    const height = rect.height || this.canvas.height;
    if (!width || !height) return;

    const px = packet.x * width;
    const py = packet.y * height;

    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (packet.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = (packet.size || 6) * 4;
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else if (packet.tool === 'highlighter') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = (packet.size || 4) * 3.2;
      ctx.strokeStyle = packet.color || '#FFCC00';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1.0;
      ctx.lineWidth = packet.size || 4;
      ctx.strokeStyle = packet.color || '#FF3B30';
    }

    if (packet.phase === 'start') {
      this.activeStrokes.set(packet.id, { lastX: px, lastY: py });
      ctx.beginPath();
      ctx.arc(px, py, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fillStyle = packet.tool === 'eraser' ? 'rgba(0,0,0,1)' : packet.color || '#FF3B30';
      ctx.fill();
    } else if (packet.phase === 'move' || packet.phase === 'end') {
      const prev = this.activeStrokes.get(packet.id) || { lastX: px, lastY: py };
      ctx.beginPath();
      ctx.moveTo(prev.lastX, prev.lastY);
      const midX = (prev.lastX + px) / 2;
      const midY = (prev.lastY + py) / 2;
      ctx.quadraticCurveTo(prev.lastX, prev.lastY, midX, midY);
      ctx.lineTo(px, py);
      ctx.stroke();

      if (packet.phase === 'end') {
        this.activeStrokes.delete(packet.id);
      } else {
        this.activeStrokes.set(packet.id, { lastX: px, lastY: py });
      }
    }

    ctx.restore();
  }

  clear(emitLocal = false) {
    const rect = this.canvas.getBoundingClientRect();
    this.ctx.clearRect(0, 0, rect.width || this.canvas.width, rect.height || this.canvas.height);
    this.activeStrokes.clear();
    if (emitLocal) {
      this.onLocalClear?.();
    }
  }
}
