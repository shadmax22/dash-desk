# System Architecture Specification

## 1. Architectural Overview

This application is an ultra-lightweight, cross-platform (**macOS & Windows**) 1-on-1 real-time communication and screen-annotation system built on **Tauri v2** and **Native WebRTC**.

Unlike Electron-based apps (Slack, Teams, Discord) that bundle a 200MB+ Chromium binary and consume 500MB+ RAM, this system uses:
- **Tauri v2 Core (Rust):** Handles native OS windowing, transparent click-through desktop overlays, global shortcuts, and peer-to-peer bootstrap signaling (~10MB binary, ~35MB idle RAM).
- **OS Native WebView:** Uses Apple's built-in **WKWebView** on macOS and Microsoft's built-in **WebView2** on Windows.
- **Direct Peer-to-Peer WebRTC:** All audio, camera video, screen sharing, and pen-drawing vectors travel directly between the two computers using Google's public STUN server (`stun:stun.l.google.com:19302`).

---

## 2. High-Level Data Flow Architecture

```mermaid
flowchart LR
    subgraph PeerA ["Computer A (Presenter / Host)"]
        UI_A["Main Meeting Window (WebView)"]
        Overlay_A["Transparent Desktop Overlay Window"]
        Rust_A["Tauri Rust Core (Signaling Listener & Window Mgr)"]
        RTC_A["RTCPeerConnection"]
        
        UI_A <-->|"Tauri IPC Events"| Rust_A
        Overlay_A <-->|"Tauri IPC / BroadcastChannel"| UI_A
        UI_A --- RTC_A
    end

    STUN["Google Public STUN\nstun.l.google.com:19302"]

    subgraph PeerB ["Computer B (Caller / Viewer)"]
        UI_B["Main Meeting Window (WebView)"]
        Overlay_B["Transparent Desktop Overlay Window"]
        Rust_B["Tauri Rust Core (Handshake Client & Window Mgr)"]
        RTC_B["RTCPeerConnection"]

        UI_B <-->|"Tauri IPC Events"| Rust_B
        Overlay_B <-->|"Tauri IPC / BroadcastChannel"| UI_B
        UI_B --- RTC_B
    end

    RTC_A -.->|"1. Discover Public IP:Port"| STUN
    RTC_B -.->|"1. Discover Public IP:Port"| STUN
    Rust_B ==>|"2. Direct Bootstrap Handshake (SDP + ICE)"| Rust_A
    RTC_A <==>|"3a. SRTP Media: Voice + Camera (UDP P2P)"| RTC_B
    RTC_A <==>|"3b. SRTP Media: Screen Share Track (UDP P2P)"| RTC_B
    RTC_A <==>|"3c. SCTP RTCDataChannel: Pen Vector Strokes (<10ms)"| RTC_B
```

### Data Channels & Protocols Breakdown

| Stream Type | Transport Protocol | Payload Format | Bandwidth / Latency | Flow Direction |
| :--- | :--- | :--- | :--- | :--- |
| **Bootstrap Signaling** | Direct TCP/UDP Socket (Rust) + Manual SDP Token Fallback | JSON (`{ type, sdp, candidates, token }`) | ~2 KB total (Once at connect) | Peer B ↔ Peer A |
| **Voice Stream** | WebRTC SRTP over UDP | Opus Audio (48kHz, Echo Cancellation, Noise Suppression) | ~32–64 Kbps / <25ms | Bidirectional P2P |
| **Camera Stream** | WebRTC SRTP over UDP | VP8 / H.264 Hardware Accelerated (720p @ 30fps) | ~600–1200 Kbps / <35ms | Bidirectional P2P |
| **Screen Share** | WebRTC SRTP over UDP | VP9 / H.264 (1080p/Retina @ 30-60fps) | ~1.5–3.5 Mbps / <40ms | Presenter → Viewer |
| **Pen Drawing** | WebRTC `RTCDataChannel` (SCTP over DTLS/UDP) | Normalized JSON/Binary Vector Packets | <5 Kbps / **5–15ms** | Bidirectional P2P |

---

## 3. Folder Structure (a)

```text
video-call/
├── docs/
│   ├── user_flow.md                  # End-to-end user journey & screen rules
│   ├── architecture.md               # System design, data flows, modules & diagrams
│   └── plan.md                       # Phased engineering & verification plan
│
├── index.html                        # Entry HTML for Main Meeting Window
├── overlay.html                      # Entry HTML for Transparent Desktop Annotation Window
├── package.json                      # Frontend dependencies & build scripts
├── vite.config.js                    # Multi-page Vite bundler config (main + overlay)
│
├── src/                              # Frontend Application (Vanilla JS / Modular ES6 + CSS)
│   ├── main.js                       # Bootstraps main window UI & state machine
│   ├── styles/
│   │   ├── main.css                  # Glassmorphic dark UI styles for Join & Lobby views
│   │   └── overlay.css               # Transparent fullscreen overlay & floating pen pill styles
│   │
│   ├── modules/
│   │   ├── signaling/
│   │   │   └── handshake.js          # Direct IP/Port & Token handshake +Join-screen guard
│   │   ├── webrtc/
│   │   │   ├── peerManager.js        # RTCPeerConnection, STUN config, ICE gathering
│   │   │   ├── mediaManager.js       # Camera, Mic, & Screen Share track management
│   │   │   └── dataChannel.js        # Ordered/Unordered RTCDataChannel for pen strokes & control events
│   │   ├── annotation/
│   │   │   ├── canvasEngine.js       # 2D HTML5 Canvas bezier stroke renderer (0..1 normalized coords)
│   │   │   └── overlayBridge.js      # Syncs strokes between Main WebRTC Window & Transparent Desktop Overlay
│   │   └── ui/
│   │       ├── joinView.js           # Join/Host credentials view & Connect-to-Peer form
│   │       └── lobbyView.js          # Active call stage, PiP camera, & bottom floating dock
│   │
│   └── overlay/
│       └── overlayApp.js             # Transparent desktop overlay entry, click-through toggle & local drawing
│
└── src-tauri/                        # Native Cross-Platform Core (Rust - Tauri v2)
    ├── Cargo.toml                    # Rust dependencies (tauri, tokio, serde, local-ip-address)
    ├── tauri.conf.json               # Multi-window definitions (main + transparent always-on-top overlay)
    ├── capabilities/
    │   └── default.json              # Tauri v2 permissions for windows, cursor ignore, & shortcuts
    └── src/
        ├── main.rs                   # Binary entry point
        ├── lib.rs                    # Tauri app builder & command registration
        ├── signaling_server.rs       # Lightweight P2P TCP/UDP handshake listener (active only on Join Screen)
        └── window_manager.rs         # Controls transparent overlay visibility & mouse click-through state
```

---

## 4. Core Modules Breakdown (b)

### 4.1 Native Rust Core (`src-tauri/src/`)

1. **`signaling_server.rs` (Direct P2P Bootstrap Engine)**
   - **Responsibility:** Allows Peer B to connect directly to Peer A via IP + Port + Token when Peer A is waiting on the Join Screen.
   - **Lifecycle Guard:** Exposes `start_join_listener(port, token)` and `stop_join_listener()`. The listener only accepts handshakes while Peer A is actively on the `JoinMeeting` screen. If Peer A leaves the screen, `stop_join_listener()` drops the socket immediately.
   - **NAT Traversal Support:** Also supports UDP hole-punching / STUN public endpoint discovery and compressed SDP token encoding so connections succeed across home routers.

2. **`window_manager.rs` (Transparent Desktop Overlay Controller)**
   - **Responsibility:** Manages the second Tauri window (`label: "annotation-overlay"`).
   - **Key Commands:**
     - `show_annotation_overlay(monitor_bounds)`: Sizes the borderless transparent window to match the shared screen.
     - `set_overlay_click_through(ignore_cursor: bool)`: Calls `window.set_ignore_cursor_events(ignore_cursor)` on macOS (`NSWindow.ignoresMouseEvents`) and Windows (`WS_EX_TRANSPARENT` / `WS_EX_LAYERED`).
     - `hide_annotation_overlay()`: Hides the overlay when screen sharing stops.

---

### 4.2 Frontend WebRTC & Annotation Modules (`src/modules/`)

1. **`webrtc/peerManager.js`**
   - Configures `RTCPeerConnection` with Google's free STUN servers:
     ```javascript
     const RTC_CONFIG = {
       iceServers: [
         { urls: "stun:stun.l.google.com:19302" },
         { urls: "stun:stun1.l.google.com:19302" }
       ]
     };
     ```
   - Collects ICE candidates and bundles them into a single self-contained SDP payload (or streams them over the direct handshake socket) so connection establishment takes <1 second.

2. **`webrtc/mediaManager.js`**
   - Manages three media tracks:
     - **Microphone Audio Track:** `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })`
     - **Camera Video Track:** `getUserMedia({ video: { width: 1280, height: 720, frameRate: 30 } })`
     - **Screen Share Video Track:** `getDisplayMedia({ video: { frameRate: 60 }, audio: true })`
   - Supports dynamic track addition/replacement (`RTCRtpSender.replaceTrack` or second video transceiver) without dropping the call.

3. **`webrtc/dataChannel.js`**
   - Creates a low-latency `RTCDataChannel` labeled `"annotate-sync"`.
   - Packet Schema for Pen Drawing:
     ```json
     {
       "t": "stroke",
       "id": "s-104",
       "phase": "start | move | end | clear",
       "x": 0.4521,
       "y": 0.6104,
       "color": "#FF3B30",
       "size": 4,
       "tool": "pen | highlighter | eraser"
     }
     ```
   - Coordinates `x` and `y` are **normalized (`0.0` to `1.0`)** relative to the shared screen's aspect ratio so drawings align with pixel precision even if Peer A has a 4K Mac Retina screen and Peer B has a 1080p Windows monitor.

4. **`annotation/canvasEngine.js` & `overlayBridge.js`**
   - Renders smooth quadratic Bézier curves on an HTML5 `<canvas>` at 60–120fps.
   - Uses `BroadcastChannel('desktop-overlay-sync')` + Tauri window events to mirror every remote and local stroke onto the presenter's native transparent desktop overlay window instantaneously.

---

## 5. Sequence Diagrams (c)

### 5.1 Connection & "Join Screen Active" Guard Sequence

```mermaid
sequenceDiagram
    autonumber
    actor UserA as Peer A (Waiting on Join Screen)
    participant AppA as Peer A App (UI + Rust Listener)
    participant STUN as Google STUN Server
    participant AppB as Peer B App (Caller)
    actor UserB as Peer B (Initiator)

    UserA->>AppA: Opens App -> Stays on "Join Screen"
    AppA->>STUN: Binding Request (Discover Public/LAN IP & Port)
    STUN-->>AppA: Mapped Address (IP_A, Port_A)
    AppA->>AppA: start_join_listener(Port_A, SessionToken)
    AppA-->>UserA: Displays IP_A, Port_A, & SessionToken ("Ready to Join")

    UserA->>UserB: Shares IP_A, Port_A, & SessionToken (Voice/Chat)
    UserB->>AppB: Enters IP_A, Port_A, & SessionToken on Invite Screen
    UserB->>AppB: Clicks "Connect"

    AppB->>STUN: Gather Local + STUN ICE Candidates
    STUN-->>AppB: ICE Candidates Ready
    AppB->>AppA: Send Handshake Request (SessionToken + SDP Offer + ICE)

    alt Peer A is NOT on Join Screen (Listener Closed)
        AppA--xAppB: Connection Refused / Timeout
        AppB-->>UserB: Error: "Peer A is not on the Join Screen"
    else Peer A IS on Join Screen (Listener Active & Token Valid)
        AppA->>AppA: Verify SessionToken & Set Remote SDP Offer
        AppA->>STUN: Gather Local + STUN ICE Candidates
        STUN-->>AppA: ICE Candidates Ready
        AppA-->>AppB: Reply with SDP Answer + ICE Candidates
        AppB->>AppB: Set Remote SDP Answer
        AppA->>AppA: Stop Join Listener & Transition to Meeting Lobby
        AppB->>AppB: Transition to Meeting Lobby
        AppA<<->>AppB: Direct Encrypted P2P Media & DataChannel Active!
    end
```

---

### 5.2 Screen Sharing & Real-Time Cross-Screen Pen Drawing Sequence

```mermaid
sequenceDiagram
    autonumber
    actor UserA as Peer A (Presenter)
    participant MainA as Peer A Main Window
    participant OverlayA as Peer A Transparent Desktop Overlay
    participant DataChan as WebRTC P2P DataChannel
    participant MainB as Peer B Main Window (Viewer)
    actor UserB as Peer B (Remote Drawer)

    UserA->>MainA: Clicks "Share Screen"
    MainA->>MainA: Capture Display Stream (getDisplayMedia)
    MainA->>MainB: Stream Screen Video Track via WebRTC SRTP
    MainA->>DataChan: Send { t: "screen-state", active: true, aspect: 1.777 }
    
    MainA->>OverlayA: Tauri Command: show_annotation_overlay()
    OverlayA->>OverlayA: Fullscreen Transparent Always-on-Top (Click-Through = TRUE)

    Note over UserA,UserB: Peer B now sees Peer A's desktop screen live and activates Pen Tool

    UserB->>MainB: Toggles Pen Tool & Draws over Screen Video (PointerDown/Move)
    MainB->>MainB: Normalize (x, y) to [0.0 .. 1.0] & Render Locally
    MainB->>DataChan: Send Stroke Packet { t: "stroke", phase: "move", x: 0.42, y: 0.31, color: "#00FF88" }
    DataChan->>MainA: Receive Stroke Packet (<10ms latency)
    MainA->>OverlayA: Forward Stroke via IPC / BroadcastChannel
    OverlayA->>OverlayA: Denormalize (x * screenWidth, y * screenHeight) & Draw Bezier Curve

    Note over UserA,OverlayA: Peer A sees Peer B's pen ink directly over VS Code / Desktop while continuing to click & type!

    UserA->>OverlayA: Presses Shortcut (Cmd/Ctrl+Shift+D) to Draw Locally
    OverlayA->>OverlayA: set_overlay_click_through(FALSE) -> Captures Mouse Input
    UserA->>OverlayA: Draws Stroke on Desktop
    OverlayA->>MainA: Emit Local Stroke
    MainA->>DataChan: Send Stroke Packet to Peer B
    DataChan->>MainB: Render Peer A's Stroke on Peer B's Screen View
```
