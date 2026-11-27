# Implementation Plan (`plan.md`)

## Goal
Build a super-lightweight, cross-platform (**macOS & Windows**) 1-on-1 meeting application using **Tauri v2** and **Native WebRTC** (STUN-only, $0 server cost) supporting:
1. Direct Manual Connection via IP / Port / Session Code (with a strict **Join Screen Active Guard**).
2. Low-latency 1-on-1 Voice & Camera calling.
3. High-definition Screen Sharing.
4. Collaborative Pen Drawing directly over the shared screen (via a native transparent always-on-top desktop overlay window).

---

## Development Phases

### Phase 1: Project Scaffolding & Dual-Window Tauri v2 Setup
- [x] Initialize Vite + Vanilla ES6 modular frontend (`package.json`, `vite.config.js`).
- [x] Configure multi-page entry points:
  - `index.html` (Main Meeting Window: Join Screen & Lobby)
  - `overlay.html` (Transparent Fullscreen Annotation Overlay Window)
- [x] Initialize `src-tauri/` (Tauri v2 configuration in `tauri.conf.json` & `Cargo.toml`):
  - Configure `main` window (`1100x720`, dark theme, resizable).
  - Configure `annotation-overlay` window (`transparent: true`, `decorations: false`, `alwaysOnTop: true`, `skipTaskbar: true`, `visible: false`).
- [x] Implement `window_manager.rs` with Tauri commands:
  - `show_annotation_overlay(click_through: bool)`
  - `hide_annotation_overlay()`
  - `set_overlay_click_through(ignore_cursor: bool)`

### Phase 2: Direct Handshake & "Join Screen Active" Guard
- [x] Implement `signaling_server.rs` in Rust + `handshake.js` in the frontend:
  - Detect local LAN IP and STUN-mapped public IP/Port (`stun:stun.l.google.com:19302`).
  - Generate a session verification token/PIN and pre-warm ICE candidates.
  - Run an embedded lightweight TCP/HTTP handshake listener **only while the user is on the Join Screen**.
  - Stop/close the listener immediately when the user leaves the Join Screen or enters a call.
  - Include a 1-click compressed SDP Code copy/paste fallback for symmetric/strict router NATs where incoming ports are blocked by ISP firewalls.

### Phase 3: WebRTC Core (Voice, Camera, & Screen Share)
- [x] Build `peerManager.js`:
  - `RTCPeerConnection` lifecycle management, ICE candidate bundling, connection state monitoring (`connecting`, `connected`, `disconnected`).
- [x] Build `mediaManager.js`:
  - Camera & Microphone initialization with hardware echo cancellation and noise suppression.
  - Mute/Unmute Audio and Enable/Disable Video controls.
  - Screen Share capture via `navigator.mediaDevices.getDisplayMedia()`.
  - Dynamic track switching/streaming so remote peer views the shared screen in full stage while keeping camera in Picture-in-Picture (PiP).

### Phase 4: Collaborative Pen Drawing & Transparent Desktop Overlay
- [x] Build `dataChannel.js`:
  - Establish the `"annotate-sync"` `RTCDataChannel` between Peer A and Peer B.
  - Transmit normalized vector coordinates (`x: 0..1, y: 0..1`), stroke color, width, tool (`pen`, `highlighter`, `eraser`), and `clear` commands.
- [x] Build `canvasEngine.js`:
  - High-DPI (`devicePixelRatio`) HTML5 2D Canvas engine with smooth quadratic curve interpolation.
  - Support pointer pressure and variable stroke widths.
- [x] Build `overlayApp.js` & `overlayBridge.js`:
  - Connect the Main Window's `RTCDataChannel` to the Transparent Overlay Window.
  - Render incoming remote strokes directly over the presenter's desktop screen while keeping the desktop clickable (`ignoreCursorEvents = true`).
  - Provide a compact floating pen toolbar on the overlay so the presenter can also switch between **Pointer Mode (Click-Through)** and **Draw Mode (Pen/Eraser/Clear)**.

### Phase 5: UI/UX Polish & Cross-Platform Verification
- [x] Design a clean, modern dark glassmorphic UI (`src/styles/main.css` & `overlay.css`):
  - **JoinMeeting Screen:** Clear split/tab layout for *"My Join Credentials (Waiting Mode)"* and *"Connect to Peer (Invite Mode)"*, plus live camera/mic self-check.
  - **Meeting Lobby:** Edge-to-edge video/screen stage, draggable PiP webcam, status indicators (latency/connection badge), and floating dock controls.
- [x] End-to-End Verification:
  - Test Join Screen guard (connection succeeds when target is on Join Screen; rejects when not).
  - Verify bidirectional voice & camera streams.
  - Verify screen sharing + bidirectional pen annotation across both the viewer canvas and the presenter's transparent desktop overlay.

---

## Milestones & Estimated Footprint

| Metric | Target |
| :--- | :--- |
| **Installer Size (macOS `.dmg` / Windows `.msi`)** | **< 12 MB** |
| **Idle Memory Usage** | **30 MB – 55 MB** |
| **Active Call + Screen Share Memory** | **80 MB – 130 MB** |
| **Pen Stroke Sync Latency** | **< 15 ms (P2P DataChannel)** |
| **Recurring Server / Cloud Cost** | **$0.00 (100% P2P + Google Free STUN)** |
