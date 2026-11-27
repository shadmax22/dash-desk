# User Flow Specification

## Overview
This document defines the end-to-end user experience for the **1-on-1 Lightweight Desktop Meeting System** (macOS & Windows via Tauri v2). In Phase 1 (Serverless / Direct Manual Connection), two peers connect directly without a cloud backend by sharing connection parameters from the **Join / Ready Screen**.

---

## Core Screens

1. **Join / Connect Screen (Entry Point)**
   - **Tab A: Receive / Wait for Connection (Join Mode)**
     - Displays the user's live camera/mic preview.
     - Displays the user's **Connection Credentials** (Public/LAN IP, Listening Port, Session Token / Offer Code) with one-click copy buttons.
     - Keeps an active connection listener open ONLY while the user is on this screen.
   - **Tab B: Invite / Connect to Peer**
     - Input fields for the remote peer's **IP Address / Host**, **Port / Session ID**, and **Connection Token**.
     - **"Connect Now"** CTA button.
2. **Meeting Lobby / Active Call Screen**
   - Full-stage remote video or shared screen view.
   - Draggable Picture-in-Picture (PiP) local camera preview.
   - Floating bottom control bar: Mic Mute, Camera Toggle, Screen Share, Pen / Annotate Toggle, End Call.
3. **Transparent Screen Annotation Overlay (Dual-Window Mode)**
   - Activated when either user shares their screen and toggles the **Pen / Draw** tool.
   - Fullscreen transparent overlay window (`alwaysOnTop`) that sits over the presenter's desktop applications (VS Code, Browser, Slides, etc.).
   - Allows both the presenter and the remote viewer to draw in real time on top of the shared screen.

---

## Step-by-Step User Journey

```mermaid
flowchart TD
    Start(["User Opens App"]) --> Entry["JoinMeeting Screen"]
    
    subgraph PeerA ["Peer A (Waiting Peer)"]
        Entry --> JoinMode["Opens 'Join / My Credentials' View"]
        JoinMode --> ListenerOn["Listener Active: Displays IP, Port & Session Key"]
        ListenerOn --> CheckScreen{"Is Peer A still on Join Screen?"}
        CheckScreen -- "No (Closed/Navigated away)" --> Reject["Connection Refused / Timeout"]
        CheckScreen -- "Yes (Active)" --> AcceptHandshake["Accepts Incoming Handshake & Auto-Replies Answer"]
    end

    subgraph PeerB ["Peer B (Initiating Peer)"]
        Entry --> InviteMode["Opens 'Connect to Peer' View"]
        InviteMode --> EnterFields["Enters Peer A's IP + Port + Session Key"]
        EnterFields --> ClickConnect["Clicks 'Connect'"]
    end

    ClickConnect --> CheckScreen
    AcceptHandshake --> P2PEstablished["WebRTC Direct P2P Established (STUN)"]

    subgraph ActiveMeeting ["Meeting Lobby (1-on-1 Session)"]
        P2PEstablished --> MediaFlow["Both Peers See & Hear Each Other (Camera + Voice)"]
        MediaFlow --> ScreenShareAction{"User Starts Screen Share?"}
        ScreenShareAction -- "Yes" --> StreamScreen["Screen Track Replaces/Joins Video Stream"]
        StreamScreen --> OverlaySpawn["Presenter's App Spawns Transparent Desktop Overlay"]
        OverlaySpawn --> RemoteDraw["Remote Peer or Presenter Draws with Pen"]
        RemoteDraw --> DataChannelSync["Coordinates Stream via RTCDataChannel (<10ms)"]
        DataChannelSync --> RenderInk["Ink Renders Live Over Presenter's Actual Desktop & Viewer's Screen"]
    end
```

---

## Detailed Screen-by-Screen Flow

### Step 1: Application Launch (`JoinMeeting` Screen)
- When the user launches the application on macOS or Windows, they land directly on the **JoinMeeting Screen**.
- The app initializes local media permissions (Microphone & Camera) and queries the Google STUN server (`stun:stun.l.google.com:19302`) to discover the machine's external/NAT-mapped IP and port alongside local LAN IPs.

### Step 2: Preparing to Receive a Call (Peer A)
- **Requirement:** Peer A **must** remain on the **Join Screen** to be reachable.
- While on this screen:
  - The app opens a lightweight signaling listener socket (and STUN keep-alive).
  - The UI displays Peer A's required connection fields:
    - **Host / IP Address** (e.g., `203.0.113.45` or `192.168.1.42`)
    - **Port** (e.g., `54321`)
    - **Session PIN / Offer Code** (short verification key or compressed SDP token)
  - A status pill shows: `🟢 Ready & Waiting for Peer...`
- **Guard Condition:** If Peer A navigates away from the Join Screen or minimizes/deactivates the listener, the listener closes immediately and incoming connection attempts are rejected.

### Step 3: Initiating the Connection (Peer B)
- Peer B switches to the **Invite / Connect** panel on their `JoinMeeting` screen.
- Peer B enters the fields shared by Peer A:
  1. **Target IP Address**
  2. **Target Port / Session Token**
  3. *(Optional)* Manual SDP Answer verification if both peers are behind strict NATs.
- Peer B clicks **"Connect to Peer"**.
- If Peer A is on the Join Screen:
  - Peer B's app exchanges the WebRTC SDP Offer and Answer + ICE Candidates directly with Peer A.
  - Both apps verify the connection state (`RTCPeerConnection.connectionState === "connected"`).
- If Peer A is **not** on the Join Screen:
  - Peer B sees an immediate feedback toast: *"Peer is not currently on the Join Screen or is unreachable."*

### Step 4: Entering the Meeting Lobby
- Once the P2P connection transitions to `connected`, both Peer A and Peer B automatically transition to the **Meeting Lobby**.
- **Default State in Lobby:**
  - **Voice:** Active (Opus hardware echo-cancelled audio).
  - **Camera:** Active (Main view shows remote peer; corner PiP shows self-view).
  - **Controls Bar:**
    - `Mic Toggle` (Mute/Unmute)
    - `Camera Toggle` (On/Off)
    - `Share Screen` (Start/Stop display capture)
    - `Pen / Draw` (Enabled when screen sharing is active)
    - `Disconnect` (Ends P2P session and returns to `JoinMeeting` screen)

### Step 5: Screen Sharing & Collaborative Pen Drawing
1. **Starting Screen Share:**
   - Either user (say, Peer A) clicks **"Share Screen"** and selects their desktop screen or window.
   - Peer B's main stage switches to Peer A's shared screen stream in crisp 1080p/60fps, while Peer A's webcam moves to a smaller floating tile.
2. **Spawning the Transparent Overlay (Presenter Side - Peer A):**
   - Tauri spawns/activates a fullscreen, borderless, transparent overlay window (`alwaysOnTop: true`) covering Peer A's shared display.
   - By default, this overlay is in **Click-Through Mode** (`set_ignore_cursor_events(true)`), so Peer A can use VS Code, browsers, or slides normally.
3. **Drawing Over the Shared Screen (Remote Peer B or Presenter Peer A):**
   - **When Peer B (Viewer) draws:**
     - Peer B toggles the **Pen Tool** in their meeting window and draws directly on top of the incoming screen-share video.
     - Normalized coordinates `(x: 0.0–1.0, y: 0.0–1.0, color, width, tool)` are sent instantly over the WebRTC `RTCDataChannel`.
     - Peer A's transparent desktop overlay receives those coordinates and renders the ink **directly on top of Peer A's real desktop screen** in real time!
   - **When Peer A (Presenter) draws:**
     - Peer A clicks the floating mini-toolbar (or presses `Cmd/Ctrl + Shift + D`) to switch their overlay from *Click-Through* to *Draw Mode*.
     - Peer A draws directly over their desktop apps, and the strokes sync immediately to Peer B via `RTCDataChannel`.
4. **Stopping Screen Share:**
   - Clicking **"Stop Sharing"** closes the transparent overlay window, clears the canvas, and restores the standard 1-on-1 camera view.

---

## Error & Edge-Case Flows

| Scenario | System Behavior |
| :--- | :--- |
| **Target user is not on Join Screen** | Connection handshake fails within 5s timeout; UI displays `"Target peer is not waiting on the Join Screen."` |
| **Incorrect IP or Session Token entered** | Handshake validation rejects token; UI displays `"Invalid connection fields or token mismatch."` |
| **Strict NAT prevents direct TCP/UDP socket** | App automatically surfaces the 1-click **"Copy Manual Handshake Token"** fallback so peers can complete the STUN SDP swap without opening router ports. |
| **Network drop during active call** | WebRTC triggers `iceRestart()`; UI shows `"Reconnecting..."` banner for 10s before returning to `JoinMeeting` screen. |
