import Cocoa
import WebKit

/// Bridges `window.__TAURI_INTERNALS__.invoke(cmd, args)` from the WebView JS to native macOS AppKit window controls.
class NativeBridgeHandler: NSObject, WKScriptMessageHandler {
    weak var appDelegate: AppDelegate?

    init(appDelegate: AppDelegate) {
        self.appDelegate = appDelegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let dict = message.body as? [String: Any],
              let cmd = dict["cmd"] as? String else { return }
        let args = dict["args"] as? [String: Any] ?? [:]
        let callbackId = dict["callbackId"] as? String ?? ""

        DispatchQueue.main.async {
            self.appDelegate?.handleBridgeCommand(cmd: cmd, args: args, callbackId: callbackId, webView: message.webView)
        }
    }
}

class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    var mainWindow: NSWindow!
    var mainWebView: WKWebView!

    var overlayWindow: NSWindow!
    var overlayWebView: WKWebView!

    var isOverlayVisible = false
    var isOverlayClickThrough = true
    var serverPort: Int = 5174

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let portEnv = ProcessInfo.processInfo.environment["LITEMEET_PORT"], let p = Int(portEnv) {
            serverPort = p
        }

        setupMainMenu()
        setupMainWindow()
        setupTransparentOverlayWindow()
        setupMouseHoverMonitorForOverlayToolbar()

        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    // MARK: - Main Meeting Window
    func setupMainWindow() {
        let config = createSharedWebViewConfig()
        mainWebView = WKWebView(frame: .zero, configuration: config)
        mainWebView.uiDelegate = self
        mainWebView.navigationDelegate = self
        mainWebView.setValue(false, forKey: "drawsBackground")

        let rect = NSRect(x: 0, y: 0, width: 1160, height: 760)
        mainWindow = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        mainWindow.title = "LiteMeet P2P — 1-on-1 Direct Meeting & Screen Annotation"
        mainWindow.minSize = NSSize(width: 900, height: 620)
        mainWindow.backgroundColor = NSColor(calibratedRed: 0.04, green: 0.05, blue: 0.09, alpha: 1.0)
        mainWindow.appearance = NSAppearance(named: .darkAqua)
        mainWindow.contentView = mainWebView
        mainWindow.center()
        mainWindow.makeKeyAndOrderFront(nil)

        if let url = URL(string: "http://localhost:\(serverPort)/index.html") {
            mainWebView.load(URLRequest(url: url))
        }
    }

    // MARK: - Fullscreen Transparent Desktop Annotation Overlay Window
    func setupTransparentOverlayWindow() {
        let screenFrame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let config = createSharedWebViewConfig()

        overlayWebView = WKWebView(frame: screenFrame, configuration: config)
        overlayWebView.uiDelegate = self
        overlayWebView.setValue(false, forKey: "drawsBackground")

        overlayWindow = NSWindow(
            contentRect: screenFrame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        overlayWindow.isOpaque = false
        overlayWindow.backgroundColor = .clear
        overlayWindow.hasShadow = false
        overlayWindow.level = .floating
        overlayWindow.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        overlayWindow.ignoresMouseEvents = true
        overlayWindow.contentView = overlayWebView

        if let url = URL(string: "http://localhost:\(serverPort)/overlay.html") {
            overlayWebView.load(URLRequest(url: url))
        }
    }

    /// Smart Click-Through Monitor:
    /// When the transparent overlay is in "Click-Through Mode", clicks pass through to VS Code / Desktop apps.
    /// However, when the user moves their mouse over the top floating pill toolbar (top-center 75px of screen),
    /// we temporarily enable mouse events on the overlay so the user can click "Enable Pen", change colors, or clear ink!
    func setupMouseHoverMonitorForOverlayToolbar() {
        let checkCursorPosition: () -> Void = { [weak self] in
            guard let self = self, self.isOverlayVisible else { return }
            if !self.isOverlayClickThrough {
                // In Draw Mode, the entire fullscreen canvas captures pen strokes
                if self.overlayWindow.ignoresMouseEvents {
                    self.overlayWindow.ignoresMouseEvents = false
                }
                return
            }

            guard let screen = NSScreen.main else { return }
            let mouseLoc = NSEvent.mouseLocation
            let screenFrame = screen.frame

            // Top-center floating pill region (width ~680px, top 85px of screen)
            let pillWidth: CGFloat = 680
            let pillHeight: CGFloat = 90
            let pillMinX = screenFrame.midX - (pillWidth / 2)
            let pillMaxX = screenFrame.midX + (pillWidth / 2)
            let pillMinY = screenFrame.maxY - pillHeight

            let inPillRegion = mouseLoc.x >= pillMinX && mouseLoc.x <= pillMaxX && mouseLoc.y >= pillMinY
            let shouldIgnore = !inPillRegion
            if self.overlayWindow.ignoresMouseEvents != shouldIgnore {
                self.overlayWindow.ignoresMouseEvents = shouldIgnore
            }
        }

        NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { _ in
            checkCursorPosition()
        }
        NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { event in
            checkCursorPosition()
            return event
        }
    }

    func createSharedWebViewConfig() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        config.mediaTypesRequiringUserActionForPlayback = []

        let bridgeScript = """
        window.__TAURI_INTERNALS__ = {
          _callbacks: {},
          invoke: function(cmd, args) {
            return new Promise(function(resolve, reject) {
              var cbId = 'cb_' + Date.now() + '_' + Math.random().toString(36).slice(2);
              window.__TAURI_INTERNALS__._callbacks[cbId] = { resolve: resolve, reject: reject };
              window.webkit.messageHandlers.nativeBridge.postMessage({
                cmd: cmd,
                args: args || {},
                callbackId: cbId
              });
            });
          },
          _resolveCallback: function(cbId, payload) {
            var entry = window.__TAURI_INTERNALS__._callbacks[cbId];
            if (entry) {
              delete window.__TAURI_INTERNALS__._callbacks[cbId];
              entry.resolve(payload);
            }
          }
        };
        """

        let userScript = WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        config.userContentController.addUserScript(userScript)
        config.userContentController.add(NativeBridgeHandler(appDelegate: self), name: "nativeBridge")
        return config
    }

    func handleBridgeCommand(cmd: String, args: [String: Any], callbackId: String, webView: WKWebView?) {
        var responseJson = "null"

        switch cmd {
        case "show_annotation_overlay":
            let clickThrough = args["clickThrough"] as? Bool ?? true
            isOverlayClickThrough = clickThrough
            isOverlayVisible = true
            if let screenFrame = NSScreen.main?.frame {
                overlayWindow.setFrame(screenFrame, display: true)
            }
            overlayWindow.ignoresMouseEvents = clickThrough
            overlayWindow.orderFrontRegardless()
            responseJson = "{\"ok\":true}"

        case "hide_annotation_overlay":
            isOverlayVisible = false
            overlayWindow.orderOut(nil)
            responseJson = "{\"ok\":true}"

        case "set_overlay_click_through":
            let ignoreCursor = args["ignoreCursor"] as? Bool ?? true
            isOverlayClickThrough = ignoreCursor
            overlayWindow.ignoresMouseEvents = ignoreCursor
            responseJson = "{\"ok\":true,\"ignoreCursor\":\(ignoreCursor)}"

        case "set_join_screen_active":
            let active = args["active"] as? Bool ?? true
            responseJson = "{\"on_join_screen\":\(active)}"

        default:
            responseJson = "{\"ok\":true}"
        }

        if !callbackId.isEmpty, let wv = webView {
            wv.evaluateJavaScript("window.__TAURI_INTERNALS__._resolveCallback('\(callbackId)', \(responseJson));", completionHandler: nil)
        }
    }

    // Auto-grant Camera & Microphone WebRTC permissions inside the native desktop app
    @available(macOS 12.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.grant)
    }

    func setupMainMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)

        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Toggle Desktop Overlay", action: #selector(toggleOverlayMenuAction), keyEquivalent: "d")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit LiteMeet P2P", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        // Edit Menu so Copy/Paste (Cmd+C / Cmd+V) works in all input fields
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    @objc func toggleOverlayMenuAction() {
        if isOverlayVisible {
            isOverlayVisible = false
            overlayWindow.orderOut(nil)
        } else {
            isOverlayVisible = true
            overlayWindow.orderFrontRegardless()
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
