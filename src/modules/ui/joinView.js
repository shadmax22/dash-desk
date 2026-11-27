/**
 * JoinMeeting Screen UI Controller
 *
 * Manages:
 * - Tab 1: "Join Screen (Share My Fields)" where the user's IP, Port, Public STUN IP,
 *   and Session Key are visible and the Join Screen Listener is actively open.
 * - Tab 2: "Invite / Connect to Peer" where the user enters another user's IP, Port,
 *   and Session Key to initiate the P2P connection.
 * - Strict Join Screen Guard UI: Switching away from the Join Screen or pausing the
 *   listener immediately updates the guard state so incoming connections are blocked.
 */

export class JoinViewController {
  constructor({
    handshakeManager,
    mediaManager,
    onInitiateConnect,
    onGenerateManualOffer,
    onAcceptManualOffer,
    onFinalizeManualAnswer
  }) {
    this.handshake = handshakeManager;
    this.media = mediaManager;
    this.onInitiateConnect = onInitiateConnect;
    this.onGenerateManualOffer = onGenerateManualOffer;
    this.onAcceptManualOffer = onAcceptManualOffer;
    this.onFinalizeManualAnswer = onFinalizeManualAnswer;

    // DOM Elements
    this.screenEl = document.getElementById('screen-join');
    this.previewVideo = document.getElementById('join-preview-video');
    this.videoPlaceholder = document.getElementById('join-video-off-placeholder');
    this.micBar = document.getElementById('join-mic-bar');
    this.permBadge = document.getElementById('media-perm-badge');
    this.displayNameInput = document.getElementById('input-display-name');

    this.guardIndicator = document.getElementById('join-guard-indicator');
    this.guardText = document.getElementById('join-guard-text');
    this.stunBadge = document.getElementById('stun-status-badge');

    this.tabReceive = document.getElementById('tab-btn-receive');
    this.tabConnect = document.getElementById('tab-btn-connect');
    this.panelReceive = document.getElementById('panel-receive');
    this.panelConnect = document.getElementById('panel-connect');

    this.receiveGuardBanner = document.getElementById('receive-guard-banner');
    this.btnToggleListener = document.getElementById('btn-toggle-listener');

    this.lanIpEl = document.getElementById('my-lan-ip');
    this.portEl = document.getElementById('my-port');
    this.publicIpEl = document.getElementById('my-public-ip');
    this.sessionKeyEl = document.getElementById('my-session-key');

    this.formConnect = document.getElementById('form-connect-peer');
    this.inputTargetIp = document.getElementById('input-target-ip');
    this.inputTargetPort = document.getElementById('input-target-port');
    this.inputTargetKey = document.getElementById('input-target-key');
    this.connectFeedback = document.getElementById('connect-feedback');
    this.btnConnectSubmit = document.getElementById('btn-connect-submit');

    this.bindEvents();
  }

  bindEvents() {
    // Hardware preview toggles
    const btnMic = document.getElementById('btn-preview-mic');
    const btnCam = document.getElementById('btn-preview-cam');

    btnMic.addEventListener('click', () => {
      const enabled = this.media.toggleMic();
      btnMic.classList.toggle('active', enabled);
      btnMic.classList.toggle('muted', !enabled);
      document.getElementById('icon-preview-mic').textContent = enabled ? '🎙️ Mic On' : '🔇 Mic Muted';
    });

    btnCam.addEventListener('click', () => {
      const enabled = this.media.toggleCamera();
      btnCam.classList.toggle('active', enabled);
      btnCam.classList.toggle('muted', !enabled);
      document.getElementById('icon-preview-cam').textContent = enabled ? '📹 Cam On' : '🚫 Cam Off';
      this.videoPlaceholder.classList.toggle('hidden', enabled);
    });

    // Mode Tabs: Tab 1 (Join Screen - Active Listener) vs Tab 2 (Invite / Connect Screen)
    this.tabReceive.addEventListener('click', () => this.switchTab('receive'));
    this.tabConnect.addEventListener('click', () => this.switchTab('connect'));

    // Manual Listener Pause/Resume toggle on Join Screen
    this.btnToggleListener.addEventListener('click', () => {
      if (this.handshake.onJoinScreen) {
        this.handshake.stopJoinScreenListener(true);
      } else {
        this.handshake.startJoinScreenListener();
      }
    });

    // Copy individual credentials
    document.querySelectorAll('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.copyTarget;
        const text = document.getElementById(targetId)?.textContent?.trim();
        if (text) {
          navigator.clipboard?.writeText(text);
          const orig = btn.textContent;
          btn.textContent = 'Copied!';
          setTimeout(() => (btn.textContent = orig), 1400);
        }
      });
    });

    // Copy all connection fields as a convenient bundle
    const btnCopyAll = document.getElementById('btn-copy-all-creds');
    btnCopyAll.addEventListener('click', () => {
      const bundle = JSON.stringify({
        ip: this.handshake.lanIp,
        port: this.handshake.port,
        sessionKey: this.handshake.sessionKey
      });
      navigator.clipboard?.writeText(bundle);
      const orig = btnCopyAll.textContent;
      btnCopyAll.textContent = '✅ Copied Connection Bundle to Clipboard!';
      setTimeout(() => (btnCopyAll.textContent = orig), 1800);
    });

    // Regenerate Session Key
    document.getElementById('btn-regenerate-key').addEventListener('click', () => {
      const newKey = this.handshake.regenerateSessionKey();
      this.sessionKeyEl.textContent = newKey;
    });

    // Paste bundle helper on Invite tab
    document.getElementById('btn-paste-bundle').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        this.applyPastedBundle(text);
      } catch (_) {
        this.showConnectFeedback('Paste your JSON bundle or enter the IP, Port, and Session Key directly.', 'info');
      }
    });

    // Open a second window pre-filled to test 1-on-1 P2P connection immediately
    document.getElementById('btn-open-test-window').addEventListener('click', () => {
      // Switch current window back to Join Screen (Tab 1) so its Join Screen Listener is open!
      this.switchTab('receive');
      const testUrl = `${window.location.origin}/?connectIp=${encodeURIComponent(
        this.handshake.lanIp
      )}&connectPort=${encodeURIComponent(this.handshake.port)}&connectKey=${encodeURIComponent(
        this.handshake.sessionKey
      )}`;
      window.open(testUrl, '_blank', 'width=1060,height=740');
    });

    // Submit Direct Connection Form
    this.formConnect.addEventListener('submit', async (e) => {
      e.preventDefault();
      const targetIp = this.inputTargetIp.value.trim();
      const targetPort = Number(this.inputTargetPort.value) || 5173;
      const targetSessionKey = this.inputTargetKey.value.trim().toUpperCase();

      if (!targetIp || !targetSessionKey) {
        this.showConnectFeedback('Please enter the peer IP address and Session Key.', 'error');
        return;
      }

      this.setConnectLoading(true);
      this.showConnectFeedback('Contacting peer Join Screen & negotiating STUN P2P connection...', 'info');

      try {
        await this.onInitiateConnect({
          targetIp,
          targetPort,
          targetSessionKey,
          callerName: this.getDisplayName()
        });
      } catch (err) {
        this.showConnectFeedback(err.message, 'error');
      } finally {
        this.setConnectLoading(false);
      }
    });

    // Serverless Manual NAT Fallback Handlers
    document.getElementById('btn-generate-offer-token').addEventListener('click', async () => {
      const out = document.getElementById('output-offer-token');
      out.value = 'Gathering Google STUN candidates...';
      try {
        const token = await this.onGenerateManualOffer(this.getDisplayName());
        out.value = token;
      } catch (err) {
        out.value = `Error: ${err.message}`;
      }
    });

    document.getElementById('btn-copy-offer-token').addEventListener('click', () => {
      const val = document.getElementById('output-offer-token').value;
      if (val) navigator.clipboard?.writeText(val);
    });

    document.getElementById('btn-accept-offer-token').addEventListener('click', async () => {
      const rawOffer = document.getElementById('input-remote-offer-token').value.trim();
      if (!rawOffer) return;
      try {
        const answerToken = await this.onAcceptManualOffer(rawOffer, this.getDisplayName());
        const resBox = document.getElementById('answer-token-result');
        const outAns = document.getElementById('output-answer-token');
        resBox.classList.remove('hidden');
        outAns.value = answerToken;
      } catch (err) {
        alert(`Invalid Offer Token: ${err.message}`);
      }
    });

    document.getElementById('btn-copy-answer-token').addEventListener('click', () => {
      const val = document.getElementById('output-answer-token').value;
      if (val) navigator.clipboard?.writeText(val);
    });

    document.getElementById('btn-finalize-answer-token').addEventListener('click', async () => {
      const rawAnswer = document.getElementById('input-remote-answer-token').value.trim();
      if (!rawAnswer) return;
      try {
        await this.onFinalizeManualAnswer(rawAnswer);
      } catch (err) {
        this.showConnectFeedback(`Failed to finalize Answer Token: ${err.message}`, 'error');
      }
    });
  }

  switchTab(mode) {
    const isReceive = mode === 'receive';
    this.tabReceive.classList.toggle('active', isReceive);
    this.tabConnect.classList.toggle('active', !isReceive);
    this.panelReceive.classList.toggle('hidden', !isReceive);
    this.panelConnect.classList.toggle('hidden', isReceive);

    // STRICT USER FLOW REQUIREMENT:
    // The other person MUST be on the Join Screen (where their required fields are visible)
    // to be able to accept a connection. If they leave the Join Screen, close the listener.
    if (isReceive) {
      this.handshake.startJoinScreenListener();
    } else {
      this.handshake.stopJoinScreenListener(true);
    }
  }

  applyPastedBundle(text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed.ip) this.inputTargetIp.value = parsed.ip;
      if (parsed.port) this.inputTargetPort.value = parsed.port;
      if (parsed.sessionKey) this.inputTargetKey.value = parsed.sessionKey;
      this.showConnectFeedback('Loaded connection fields from clipboard!', 'success');
    } catch (_) {
      this.inputTargetKey.value = text.trim();
    }
  }

  updateNetworkInfo({ lanIp, port, publicIp, sessionKey }) {
    this.lanIpEl.textContent = lanIp;
    this.portEl.textContent = port;
    this.publicIpEl.textContent = publicIp;
    this.sessionKeyEl.textContent = sessionKey;

    if (!this.inputTargetIp.value) {
      this.inputTargetIp.value = lanIp;
    }
    this.inputTargetPort.value = port;
    this.stunBadge.textContent = `STUN: ${publicIp}`;
  }

  updateGuardStatus({ onJoinScreen }) {
    this.guardIndicator.classList.toggle('status-active', onJoinScreen);
    this.guardIndicator.classList.toggle('status-paused', !onJoinScreen);
    this.guardText.textContent = onJoinScreen
      ? 'Join Screen Active (Ready to Receive)'
      : 'Not on Join Screen (Incoming Blocked)';

    if (this.receiveGuardBanner) {
      this.receiveGuardBanner.classList.toggle('banner-paused', !onJoinScreen);
      const strong = this.receiveGuardBanner.querySelector('strong');
      if (strong) {
        strong.textContent = onJoinScreen
          ? 'Join Screen Listener is OPEN'
          : 'Join Screen Listener is PAUSED (Cannot Be Joined)';
      }
      this.btnToggleListener.textContent = onJoinScreen ? 'Pause Listener' : 'Resume Listener';
    }
  }

  attachPreviewStream(stream, isFallback) {
    this.previewVideo.srcObject = stream;
    this.permBadge.textContent = isFallback ? 'Live Synthetic Stream (No Webcam)' : 'Camera & Mic Ready';
  }

  updateMicLevel(pct) {
    if (this.micBar) {
      this.micBar.style.width = `${pct}%`;
    }
  }

  getDisplayName() {
    return this.displayNameInput.value.trim() || 'Mac Peer';
  }

  showConnectFeedback(message, type = 'info') {
    this.connectFeedback.textContent = message;
    this.connectFeedback.className = `feedback-banner feedback-${type}`;
    this.connectFeedback.classList.remove('hidden');
  }

  setConnectLoading(loading) {
    this.btnConnectSubmit.disabled = loading;
    this.btnConnectSubmit.textContent = loading
      ? '⏳ Connecting to Peer Join Screen...'
      : '⚡ Establish P2P Connection & Enter Lobby';
  }

  checkUrlAutoConnectParams() {
    const params = new URLSearchParams(window.location.search);
    const ip = params.get('connectIp');
    const port = params.get('connectPort');
    const key = params.get('connectKey');

    if (ip && key) {
      this.displayNameInput.value = 'Remote Peer 2';
      this.switchTab('connect');
      this.inputTargetIp.value = ip;
      if (port) this.inputTargetPort.value = port;
      this.inputTargetKey.value = key;
      this.showConnectFeedback(
        `Ready to connect to Peer (${ip}:${port || 5173} • Key: ${key}). Click "Establish P2P Connection" below!`,
        'info'
      );
    }
  }

  show() {
    this.screenEl.classList.remove('hidden');
    this.switchTab('receive');
  }

  hide() {
    this.screenEl.classList.add('hidden');
    // Once in the active call lobby, user is no longer on the Join Screen
    this.handshake.stopJoinScreenListener(true);
  }
}
