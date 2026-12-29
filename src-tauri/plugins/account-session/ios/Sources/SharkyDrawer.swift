import UIKit
import WebKit

/// Full-screen rightward and full-screen leftward gestures are mutually
/// exclusive. The account sheet never navigates to
/// the Internet. Left pans use only the current official Muse document.
@MainActor
final class SharkyDrawer: NSObject, UIGestureRecognizerDelegate, WKNavigationDelegate {
// BEGIN SHARKY MUSE PROBE
private let museSidebarProbe = #"""
/* UI only. Evaluated in the current main-frame official page, never during auth. */
((action) => {
  if (self !== top || location.protocol !== "https:" ||
      !["muse.ai", "www.muse.ai"].includes(location.hostname) ||
      /(?:^|\/)(?:log-?in|sign-?in|oauth|auth|verify|challenge)(?:\/|$)/i.test(location.pathname) ||
      document.querySelector('input[type="password"],[aria-modal="true"]')) return "blocked";
  const onScreen = (node) => {
    if (!node || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const rect = node.getBoundingClientRect();
    if (Math.min(rect.right, innerWidth) - Math.max(rect.left, 0) < 12 ||
        Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0) < 12) return false;
    for (let n = node; n; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (style.display === "none" || style.visibility !== "visible" ||
          Number(style.opacity) < 0.1) return false;
    }
    return true;
  };
  // Never click a generic “conversation” button (e.g. New conversation),
  // arbitrary icon, or form submit. The native caller only permits one tap.
  const labels = new Set([
    "sidebar", "open sidebar", "show sidebar", "toggle sidebar", "conversation list", "show conversations",
    "chat history", "show chat history", "侧边栏", "打开侧边栏", "展开侧边栏", "切换侧边栏", "对话列表",
    "打开对话列表", "展开对话列表", "会话列表", "打开会话列表", "展开会话列表",
  ]);
  const knownControl = new Set(["open-sidebar-button", "sidebar-toggle"]);
  const controls = Array.from(document.querySelectorAll("button[aria-controls],button[aria-label],button[data-testid]"))
    .filter(button => !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
      !(button.type === "submit" && button.form) &&
      (labels.has((button.getAttribute("aria-label") || "").trim().toLowerCase()) ||
       knownControl.has(button.dataset.testid || "")));
  const panels = new Set(document.querySelectorAll(
    '[data-testid="conversation-sidebar"],[data-testid="session-sidebar"],[data-testid="chat-sidebar"]'
  ));
  for (const button of controls) {
    if (button.getAttribute("aria-expanded") === "false") continue;
    const id = (button.getAttribute("aria-controls") || "").trim();
    const linked = id && !/\s/.test(id) && document.getElementById(id);
    if (linked && (linked.matches('nav,aside,[role="navigation"],[role="complementary"]') ||
        linked.querySelector('nav,[role="navigation"],[data-session-id],[data-thread-id]'))) panels.add(linked);
  }
  const visible = [...panels].filter(panel => {
    if (!onScreen(panel)) return false;
    const rect = panel.getBoundingClientRect();
    const width = Math.min(rect.right, innerWidth) - Math.max(rect.left, 0);
    if (width < Math.max(72, Math.min(rect.width * 0.8, innerWidth * 0.8))) return false;
    const list = panel.querySelectorAll('a[href],button,[data-session-id],[data-thread-id],[role="listitem"]');
    return [...list].some(row => onScreen(row));
  });
  if (visible.length === 1) return "visible";
  if (visible.length > 1) return "ambiguous";
  if (action !== "open") return "unavailable";
  const candidates = controls.filter(button => {
    if (!onScreen(button)) return false;
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    return hit && button.contains(hit);
  }).filter(button =>
    button.getAttribute("aria-expanded") !== "true" &&
    !/close|collapse|hide|关闭|收起/i.test(button.getAttribute("aria-label") || ""));
  if (candidates.length !== 1) return candidates.length ? "ambiguous" : "unavailable";
  candidates[0].click();
  return "pending"; // A click is never success. Native polls actual panel geometry.
})(__SHARKY_ACTION__)
"""#
// END SHARKY MUSE PROBE
  private weak var host: UIView?
  private let overlay = UIView()
  private let shade = UIButton(type: .custom)
  // Native progress only. This view never contains or stands in for a conversation.
  private let sheet: WKWebView
  private let html: String
  private var ready = false
  private var left: UIPanGestureRecognizer!
  private let right: SharkyRightSwipe
  private let tide = SharkyTide()
  private var animation: CADisplayLink?
  private var transitionStart: CFTimeInterval = 0
  private var transitionFrom: CGFloat = 0
  private var transitionTo: CGFloat = 0
  private var transitionDuration: CFTimeInterval = 0
  private var closingFrom: CGFloat = 1
  private var leftOrigin: CGPoint?
  var accountPage: (() -> WKWebView?)?
  var accountPanBegan: ((Bool) -> Void)?
  var officialGestureBegan: (() -> Void)?
  private var officialSource: String?
  private(set) var officialEvidence: [String: Any] = [:]
  static let sidebarWorld = WKContentWorld.world(name: "Sharky.MuseSidebar")

  private static func nativeSidebar(_ source: String) -> String {
    "window.__sharkyNativeSidebarPan = true;\n" + source
  }

  static func installSidebar(_ source: String, into controller: WKUserContentController) {
    controller.addUserScript(WKUserScript(
      source: nativeSidebar(source), injectionTime: .atDocumentStart, forMainFrameOnly: true, in: sidebarWorld))
  }

  static func evaluate(_ source: String, on web: WKWebView, done: @escaping (Any?, Error?) -> Void) {
    web.evaluateJavaScript(source, in: nil, in: sidebarWorld) { result in
      switch result {
      case .success(let value): done(value, nil)
      case .failure(let error): done(nil, error)
      }
    }
  }

  private var closePan: UIPanGestureRecognizer!
  var onDrawerProgress: ((CGFloat)->Void)?
  private var progress: CGFloat = 0 {
    didSet { onDrawerProgress?(mode == "accounts" ? progress : 0) }
  }
  private var mode = ""
  private var body: [String: Any]?
  private var requestId: UInt64 = 0
  private var watchdog: DispatchWorkItem?
  private var probing = false
  private var waitingForRows = false
  private var direction: CGFloat { mode == "accounts" ? -1 : 1 }
  private var width: CGFloat {
    let available = host?.bounds.width ?? 375
    return mode == "accounts" ? available : min(380, available * 0.86)
  }
  var page: (() -> WKWebView?)?
  var request: ((String, UInt64) -> Void)?
  var choose: ((String, [String: Any], String) -> Void)?
  var officialUnavailable: (() -> Void)?

  init(host: UIView, html: String) {
    self.host = host
    self.html = html
    self.right = SharkyRightSwipe(host: host)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    sheet = WKWebView(frame: .zero, configuration: config)
    super.init()
    left = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    left.maximumNumberOfTouches = 1
    left.delegate = self
    left.cancelsTouchesInView = false
    host.addGestureRecognizer(left)
    right.currentPage = { [weak self] in
      guard let self = self, self.overlay.isHidden, !self.probing, self.leftSwipe == nil else { return nil }
      return self.accountPage?()
    }
    right.begin = { [weak self] edge in
      guard let self = self, self.overlay.isHidden, !self.probing, self.leftSwipe == nil else { return false }
      self.accountPanBegan?(edge)
      self.begin("accounts")
      return true
    }
    right.move = { [weak self] in self?.update($0) }
    right.end = { [weak self] in self?.animate(to: $0 ? 1 : 0) }
    closePan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    closePan.delegate = self
    closePan.maximumNumberOfTouches = 1
    overlay.addGestureRecognizer(closePan)
    overlay.isHidden = true
    overlay.accessibilityViewIsModal = true
    overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    overlay.clipsToBounds = true
    host.addSubview(overlay)
    overlay.addSubview(shade)
    overlay.addSubview(sheet)
    overlay.addSubview(tide)
    shade.backgroundColor = UIColor.black.withAlphaComponent(0.62)
    shade.accessibilityLabel = "关闭抽屉"
    shade.addTarget(self, action: #selector(close), for: .touchUpInside)
    sheet.backgroundColor = Ocean.sea
    sheet.isOpaque = false
    sheet.navigationDelegate = self
    sheet.scrollView.contentInsetAdjustmentBehavior = .never
    sheet.scrollView.bounces = false
    sheet.loadHTMLString(html, baseURL: nil)
  }

  func reset(muse: Bool, source: String?) {
    officialSource = muse ? source : nil
    invalidateOfficialNavigation()
    stopAnimation()
    tide.hide()
    probing = false
    watchdog?.cancel()
    requestId += 1
    body = nil
    mode = ""
    progress = 0
    overlay.isHidden = true
    left.isEnabled = muse
    paint()
  }

  func layout() {
    guard let host = host else { return }
    overlay.frame = host.bounds
    shade.frame = overlay.bounds
    sheet.bounds = CGRect(x: 0, y: 0, width: width, height: host.bounds.height)
    let edgeX = direction < 0 ? host.bounds.width - width / 2 : width / 2
    sheet.center = CGPoint(x: edgeX, y: host.bounds.height / 2)
    update(progress)
  }

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard gesture === left else { return true }
    guard let host = host, overlay.isHidden, !probing, let web = page?(),
          let target = touch.view, target === web || target.isDescendant(of: web) else { return false }
    let point = touch.location(in: host)
    guard host.bounds.contains(point), web.bounds.width > 0, web.bounds.height > 0 else { return false }
    leftOrigin = point
    return true
  }

  func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard let pan = gesture as? UIPanGestureRecognizer, let host = host else { return false }
    if pan === left {
      return overlay.isHidden && !probing && page?() != nil &&
        leftOrigin != nil && SharkyRightSwipe.accepts(pan, in: host, direction: 1)
    }
    return pan === closePan && !overlay.isHidden && SharkyRightSwipe.accepts(pan, in: host, direction: -direction)
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                         shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === closePan, mode == "sessions", let view = otherGestureRecognizer.view {
      return view === sheet || view.isDescendant(of: sheet)
    }
    guard gestureRecognizer === left, let web = page?(), let view = otherGestureRecognizer.view else { return false }
    return view === web || view.isDescendant(of: web)
  }

  private weak var officialPage: WKWebView?
  private var officialURL: URL?
  private var officialDocumentNonce: String?
  private weak var preparedOfficialPage: WKWebView?
  private var preparedOfficialNonce: String?
  private var officialDocumentRevision: UInt64 = 0
  private var officialBridgeRequest: UInt64?
  // Unlike a single drawer's UI sequence, never reset this across reuse of
  // the same WKWebView by another drawer/controller in this process.
  private static let bridgeSequenceLock = NSLock()
  private static var bridgeSequence: UInt64 = 0

  private static func nextBridgeRequest() -> UInt64? {
    bridgeSequenceLock.lock()
    defer { bridgeSequenceLock.unlock() }
    guard bridgeSequence < UInt64.max else { return nil }
    bridgeSequence += 1
    return bridgeSequence
  }

  // A finger can reach the left rail before WK has acknowledged the bridge.
  // Keep that gesture strictly tied to its original view, URL and revision.
  private final class LeftSwipe {
    weak var page: WKWebView?
    let url: URL
    let revision: UInt64
    let entryRequestId: UInt64
    let point: CGPoint
    let bindingDeadline: TimeInterval
    var progress: CGFloat = 0
    var request: UInt64?
    var startResult: Int?
    var moveSequence: UInt64 = 0
    var webPreview = false
    var committed = false

    init(page: WKWebView, url: URL, revision: UInt64, entryRequestId: UInt64, point: CGPoint) {
      self.page = page
      self.url = url
      self.revision = revision
      self.entryRequestId = entryRequestId
      self.point = point
      self.bindingDeadline = ProcessInfo.processInfo.systemUptime + 0.9
    }
  }
  private var leftSwipe: LeftSwipe?

  // Called by the owning controller when a page commits/finishes or an
  // existing same-session page is restored. This read never opens a panel.
  func prepareOfficialDocument(_ web: WKWebView) {
    guard left.isEnabled, page?() === web, let url = web.url,
          url.scheme == "https", let host = url.host?.lowercased(),
          host == "muse.ai" || host == "www.muse.ai" else { return }
    let revision = officialDocumentRevision
    // A restored page or an interrupted document-start injection may not
    // have the receiver. Reinstall only our own idempotent script, without
    // executing the timezone, identity, approval or desktop scripts again.
    let read = "typeof window.__sharkySidebar === 'function' && typeof window.__sharkySidebarReport === 'function' ? window.__sharkySidebarDocumentNonce : null"
    let source = Self.nativeSidebar(officialSource ?? "")
    let bootstrap = """
      (() => {
        const existing = \(read);
        if (existing) return "ready:" + existing;
        \(source)
        const installed = \(read);
        return installed ? "installed:" + installed : "missing";
      })()
      """
    Self.evaluate(bootstrap, on: web) { [weak self, weak web] result, error in
      guard let self = self, let web = web, self.page?() === web, web.url == url,
            self.officialDocumentRevision == revision else { return }
      if let error = error {
        self.officialEvidence["binding"] = "evaluation-error"
        self.officialEvidence["bindingCode"] = (error as NSError).code
        return
      }
      let fields = (result as? String ?? "").split(separator: ":", maxSplits: 1)
      guard fields.count == 2, ["ready", "installed"].contains(String(fields[0])),
            fields[1].utf8.count == 32,
            fields[1].utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
        self.officialEvidence["binding"] = source.isEmpty ? "missing-source" : "missing-receiver"
        return
      }
      self.officialEvidence["binding"] = String(fields[0])
      self.preparedOfficialPage = web
      self.preparedOfficialNonce = String(fields[1])
    }
  }

  private func script(_ action: String, startPoint: CGPoint? = nil, _ done: ((Int) -> Void)? = nil) {
    guard let web = officialPage, let url = officialURL, let nonce = officialDocumentNonce,
          let bridgeRequest = officialBridgeRequest, page?() === web, web.url == url,
          let urlBytes = try? JSONEncoder().encode(url.absoluteString),
          let jsURL = String(data: urlBytes, encoding: .utf8) else { done?(-1); return }
    // A queued WK evaluation cannot be recalled by didStart. The receiver
    // checks the captured token in its own document before taking any action.
    let point = startPoint.map { ",[\(Double($0.x)),\(Double($0.y))]" } ?? ",undefined"
    let js = "window.__sharkySidebar ? window.__sharkySidebar('\(action)',\(Double(progress)),'\(nonce)'\(point),'\(bridgeRequest)',\(jsURL)) : -4"
    Self.evaluate(js, on: web) { [weak self, weak web] result, error in
      guard let self = self, let web = web, self.page?() === web,
            self.officialPage === web, self.officialURL == url, self.officialDocumentNonce == nonce,
            self.officialBridgeRequest == bridgeRequest, web.url == url else { done?(-1); return }
      let status = (result as? NSNumber)?.intValue ?? -1
      if action != "cancel" {
        self.officialEvidence["action"] = action
        self.officialEvidence["status"] = status
        if action == "icon" { self.officialEvidence["iconStatus"] = status }
        if let error = error { self.officialEvidence["actionCode"] = (error as NSError).code }
      }
      done?(status)
    }
  }

  private func finishOfficial(_ id: UInt64, opened: Bool, report: Bool = true) {
    guard probing && requestId == id else { return }
    waitingForRows = false
    if !opened { script("cancel") }
    officialPage = nil
    officialURL = nil
    officialDocumentNonce = nil
    officialBridgeRequest = nil
    probing = false
    mode = ""
    progress = 0
    if !opened && report { officialUnavailable?() }
  }

  private func verifyOfficial(_ id: UInt64) {
    guard probing, requestId == id, let web = officialPage, let url = officialURL,
          let nonce = officialDocumentNonce, let bridgeRequest = officialBridgeRequest,
          page?() === web, web.url == url else { return }
    waitingForRows = true
    // Register one same-document wait. JS verifies a hit-testable row on
    // mount and after animation; no round trip for each display update.
    let check = "return await window.__sharkySidebarAwaitRows(nonce, request, route)"
    web.callAsyncJavaScript(check, arguments: ["nonce":nonce, "request":String(bridgeRequest), "route":url.absoluteString], in:nil, in: Self.sidebarWorld) { [weak self, weak web] result in
      guard let self = self, let web = web, self.probing, self.requestId == id,
            self.page?() === web, self.officialPage === web, web.url == url,
            self.officialURL == url, self.officialDocumentNonce == nonce,
            self.officialBridgeRequest == bridgeRequest else { return }
      let status: Int
      switch result {
      case .success(let value):
        status = (value as? NSNumber)?.intValue ?? -1
      case .failure(let error):
        self.officialEvidence["actionCode"] = (error as NSError).code
        status = -1
      }
      self.officialEvidence["action"] = "visible"
      self.officialEvidence["status"] = status
      self.finishOfficial(id, opened: status == 1)
    }
  }

  private func openOfficial(_ id: UInt64, action: String, remaining: Int, icon: CGPoint? = nil) {
    guard probing && requestId == id else { return }
    script(action, startPoint: icon) { [weak self] status in
      guard let self = self, self.probing, self.requestId == id else { return }
      if status == 1 || status == 2 {
        self.verifyOfficial(id)
      } else if status == 0, (action == "request" || action == "finish"), let web = self.officialPage {
        // Only when the DOM has no unique opener. A late callback cannot
        // activate another document or a newly selected account.
        guard let nonce = self.officialDocumentNonce, let request = self.officialBridgeRequest else {
          self.finishOfficial(id, opened: false)
          return
        }
        let lookup = "window.__sharkySidebarIconBox?.('\(nonce)','\(request)',location.href)"
        Self.evaluate(lookup, on: web) { [weak self, weak web] value, _ in
          guard let self = self, let web = web, self.probing, self.requestId == id,
                self.officialPage === web, web.url == self.officialURL else { return }
          var crop: CGRect?
          if let box = value as? [NSNumber], box.count == 4 {
            let size = web.bounds.size
            let rect = CGRect(x: CGFloat(box[0].doubleValue) * size.width, y: CGFloat(box[1].doubleValue) * size.height,
                              width: CGFloat(box[2].doubleValue) * size.width, height: CGFloat(box[3].doubleValue) * size.height)
            if rect.minX >= 0 && rect.minY >= 0 && rect.maxX <= 104 && rect.maxY <= 148 &&
               rect.width >= 26 && rect.width <= 48 && rect.height >= 26 && rect.height <= 48 {
              crop = rect
            }
          }
          self.officialEvidence["buttonCrop"] = crop != nil
          SharkyMenuIcon.locate(in: web, region: crop) { [weak self, weak web] point in
            guard let self = self, let web = web, self.probing, self.requestId == id,
                  self.page?() === web, self.officialPage === web, web.url == self.officialURL else { return }
            self.officialEvidence["cornerBars"] = point != nil
            self.openOfficial(id, action: point == nil ? "open" : "icon", remaining: remaining, icon: point)
          }
        }
      } else if status == 0 && remaining > 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
          self?.openOfficial(id, action: "open", remaining: remaining - 1)
        }
      } else { self.finishOfficial(id, opened: false) }
    }
  }

  private func startOfficial() -> UInt64? {
    guard !probing, overlay.isHidden, let web = page?(), let url = web.url,
          url.scheme == "https", let host = url.host?.lowercased(),
          host == "muse.ai" || host == "www.muse.ai",
          preparedOfficialPage === web, let nonce = preparedOfficialNonce,
          let bridgeRequest = Self.nextBridgeRequest() else { return nil }
    officialPage = web
    officialURL = url
    officialDocumentNonce = nonce
    officialBridgeRequest = bridgeRequest
    waitingForRows = false
    officialEvidence = officialEvidence.filter { $0.key == "binding" || $0.key == "bindingCode" }
    requestId &+= 1
    mode = "officialMuse"
    progress = 0
    probing = true
    return requestId
  }

  private func watchOfficial(_ id: UInt64) {
    // If a web process was briefly suspended, reconcile with the actual
    // visible row before reporting a failure. Never reissue the open.
    DispatchQueue.main.asyncAfter(deadline: .now() + 6.25) { [weak self] in
      guard let self = self, self.probing, self.requestId == id, self.waitingForRows else { return }
      self.script("visible") { [weak self] status in
        if status == 1 { self?.finishOfficial(id, opened: true) }
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 7.0) { [weak self] in
      guard let self = self, self.probing, self.requestId == id else { return }
      if self.waitingForRows { self.officialEvidence["rowWaitExpired"] = true }
      self.finishOfficial(id, opened: false)
    }
  }

  func invalidateOfficialNavigation() {
    right.invalidate()
    leftOrigin = nil
    officialEvidence = [:]
    officialDocumentRevision &+= 1
    leftSwipe = nil
    preparedOfficialPage = nil
    preparedOfficialNonce = nil
    guard probing && mode == "officialMuse" else { return }
    finishOfficial(requestId, opened: false, report: false)
  }

  func openOfficialFromMessages() -> Bool {
    guard left.isEnabled, let id = startOfficial() else { return false }
    openOfficial(id, action: "request", remaining: 20)
    watchOfficial(id)
    return true
  }

  private func begin(_ panel: String) {
    guard let host = host else { return }
    stopAnimation()
    host.endEditing(true)
    host.bringSubviewToFront(overlay)
    mode = panel
    progress = 0
    layout()
    overlay.isHidden = false
    fetch()
  }

  private var quickRequest: UInt64?

  func showSessionList() {
    guard left.isEnabled, !probing, overlay.isHidden, let web = accountPage?(),
          web === page?(), let url = web.url, url.scheme == "https",
          ["muse.ai", "www.muse.ai"].contains(url.host?.lowercased() ?? "") else { return }
    begin("sessions")
    animate(to: 1)
  }

  func accounts(previous: Bool = false) {
    right.invalidate()
    leftSwipe = nil
    if probing { script("cancel"); probing = false }
    if !overlay.isHidden && mode == "accounts" { close(); return }
    begin("accounts")
    quickRequest = previous ? requestId : nil
    animate(to: 1)
  }

  private func fetch() {
    watchdog?.cancel()
    requestId += 1
    let id = requestId
    body = nil
    paint()
    let task = DispatchWorkItem { [weak self] in
      guard let self = self, self.requestId == id, self.body == nil else { return }
      self.body = ["error": "未收到应用响应，请重试。若仍失败，请返回消息页重新打开账号。"]
      self.paint()
    }
    watchdog = task
    DispatchQueue.main.asyncAfter(deadline: .now() + (mode == "accounts" ? 6.0 : 20.0), execute: task)
    request?(mode, id)
  }

  func receive(_ panel: String, _ data: [String: Any]) {
    guard !overlay.isHidden, panel == mode, (data["requestId"] as? NSNumber)?.uint64Value == requestId else { return }
    watchdog?.cancel()
    let quick = quickRequest == requestId && body == nil
    quickRequest = nil
    body = data
    paint()
    if quick, mode == "accounts", accountPage?() != nil,
       let rows = data["items"] as? [[String: Any]],
       let row = rows.first(where: { $0["previous"] as? Bool == true && $0["state"] as? String == "online" }) {
      choose?(mode, row, "")
      close()
    }
  }

  private func paint() {
    guard ready else { return }
    var args: [Any] = [mode, requestId]
    if var payload = body {
      payload.removeValue(forKey: "jump")
      args.append(payload)
    }
    guard let data = try? JSONSerialization.data(withJSONObject: args),
          let json = String(data: data, encoding: .utf8) else { return }
    sheet.evaluateJavaScript("window.drawSharkyPanel(...\(json))", completionHandler: nil)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready = true
    paint()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    ready = false
    sheet.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
    if url.absoluteString == "about:blank" { decisionHandler(.allow); return }
    decisionHandler(.cancel)
    let parts = url.pathComponents
    guard !overlay.isHidden, navigationAction.sourceFrame.isMainFrame,
          url.scheme == "sharky-local", url.host == "drawer", parts.count == 3,
          UInt64(parts[1]) == requestId else { return }
    let action = parts[2]
    if action == "refresh" { fetch(); return }
    if action == "close" { close(); return }
    guard let index = Int(action), let rows = body?["items"] as? [[String: Any]],
          rows.indices.contains(index) else { return }
    choose?(mode, rows[index], body?["jump"] as? String ?? "")
    close()
  }

  @objc private func close() { animate(to: 0) }

  private func update(_ value: CGFloat) {
    progress = max(0, min(1, value))
    if probing { return }
    sheet.transform = CGAffineTransform(translationX: direction * (progress - 1) * width, y: 0)
    shade.alpha = progress
    if mode == "accounts" { tide.render(on: sheet, progress: progress) }
  }

  private func stopAnimation() {
    animation?.invalidate()
    animation = nil
  }

  private func animate(to value: CGFloat) {
    stopAnimation()
    if value == 0 { quickRequest = nil; watchdog?.cancel() }
    transitionFrom = progress
    transitionTo = value
    if UIAccessibility.isReduceMotionEnabled || abs(value - progress) < 0.001 {
      finishAnimation()
      return
    }
    transitionStart = CACurrentMediaTime()
    transitionDuration = 0.12 + 0.15 * Double(abs(value-progress))
    let link = CADisplayLink(target:self, selector:#selector(stepTransition(_:)))
    animation = link
    link.add(to:.main, forMode:.common)
  }

  @objc private func stepTransition(_ link: CADisplayLink) {
    guard link === animation else { return }
    let elapsed = max(0, link.targetTimestamp - transitionStart)
    if elapsed >= transitionDuration { finishAnimation(); return }
    let remaining = CGFloat(1-elapsed/transitionDuration)
    update(transitionTo + (transitionFrom-transitionTo)*remaining*remaining*remaining)
  }

  private func finishAnimation() {
    stopAnimation()
    update(transitionTo)
    guard transitionTo == 0 else { return }
    overlay.isHidden = true
    tide.hide()
    body = nil
    mode = ""
    requestId &+= 1
    paint()
  }

  private func ownsLeftSwipe(_ swipe: LeftSwipe) -> Bool {
    leftSwipe === swipe && overlay.isHidden && swipe.page != nil && page?() === swipe.page
      && swipe.page?.url == swipe.url && officialDocumentRevision == swipe.revision
      && requestId == (swipe.request ?? swipe.entryRequestId)
  }

  private func moveLeftPreview(_ swipe: LeftSwipe) {
    guard ownsLeftSwipe(swipe), !swipe.committed, let status = swipe.startResult, status >= 0 else { return }
    update(swipe.progress)
    swipe.moveSequence &+= 1
    let sequence = swipe.moveSequence
    script("move") { [weak self, weak swipe] result in
      guard let self = self, let swipe = swipe, self.ownsLeftSwipe(swipe), !swipe.committed,
            swipe.moveSequence == sequence else { return }
      if result < 0 { swipe.startResult = result; return }
      swipe.webPreview = result == 1
    }
  }

  private func tryLeftBinding(_ swipe: LeftSwipe) {
    guard ownsLeftSwipe(swipe), swipe.request == nil else { return }
    if let id = startOfficial() {
      swipe.request = id
      update(swipe.progress)
      script("start", startPoint: swipe.point) { [weak self, weak swipe] status in
        guard let self = self, let swipe = swipe, self.ownsLeftSwipe(swipe), self.probing else { return }
        swipe.startResult = status
        swipe.webPreview = status == 1
        if status < 0 {
          // -3 is an interactive or horizontal gesture, not a failed drawer.
          if swipe.committed { self.completeLeftSwipe(swipe) }
          return
        }
        if swipe.committed { self.completeLeftSwipe(swipe) }
        else { self.moveLeftPreview(swipe) }
      }
      return
    }
    guard ProcessInfo.processInfo.systemUptime < swipe.bindingDeadline else {
      if swipe.committed { completeLeftSwipe(swipe) }
      return
    }
    if let web = swipe.page { prepareOfficialDocument(web) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self, weak swipe] in
      if let swipe = swipe { self?.tryLeftBinding(swipe) }
    }
  }

  private func completeLeftSwipe(_ swipe: LeftSwipe, timedOut: Bool = false) {
    guard ownsLeftSwipe(swipe), swipe.committed else { return }
    if let id = swipe.request {
      guard let status = swipe.startResult ?? (timedOut ? -4 : nil) else { return }
      leftSwipe = nil
      if status >= 0 {
        // No fallback navigation: after commit the only action is the
        // same-document official menu, once, followed by real row verification.
        openOfficial(id, action: "finish", remaining: 20)
        watchOfficial(id)
      } else {
        finishOfficial(id, opened: false, report: status != -3)
      }
    } else if timedOut || ProcessInfo.processInfo.systemUptime >= swipe.bindingDeadline {
      leftSwipe = nil
      officialUnavailable?()
    }
  }

  private func dragOfficial(_ pan: UIPanGestureRecognizer) {
    guard let host = host else { return }
    guard let origin = leftOrigin else { return }
    let dx = pan.location(in: host).x - origin.x
    switch pan.state {
    case .began:
      guard leftSwipe == nil, let web = page?(), let url = web.url, url.scheme == "https",
            ["muse.ai", "www.muse.ai"].contains(url.host?.lowercased() ?? ""),
            host.bounds.width > 0, host.bounds.height > 0 else { return }
      officialGestureBegan?()
      // The web content can be inset below a native header. Hit-test in WK coordinates.
      let point = web.convert(origin, from: host)
      guard web.bounds.contains(point) else { return }
      let start = CGPoint(x: (point.x - web.bounds.minX) / web.bounds.width,
                          y: (point.y - web.bounds.minY) / web.bounds.height)
      let swipe = LeftSwipe(page: web, url: url, revision: officialDocumentRevision,
                           entryRequestId: requestId, point: start)
      leftSwipe = swipe
      tryLeftBinding(swipe)
    case .changed:
      guard let swipe = leftSwipe, ownsLeftSwipe(swipe) else { return }
      swipe.progress = max(0, min(1, dx / max(width, 1)))
      moveLeftPreview(swipe)
    case .ended, .cancelled, .failed:
      guard let swipe = leftSwipe else { return }
      guard ownsLeftSwipe(swipe) else { leftSwipe = nil; return }
      let threshold = min(max(24, host.bounds.width * (1 - swipe.point.x) * 0.45), max(36, min(54, width * 0.17)))
      guard pan.state == .ended, dx >= abs(pan.location(in: host).y - origin.y) * 0.6, dx >= threshold || (dx >= 48 && pan.velocity(in: host).x >= 320) else {
        leftSwipe = nil
        if let id = swipe.request { finishOfficial(id, opened: false, report: false) }
        return
      }
      swipe.committed = true
      completeLeftSwipe(swipe)
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) { [weak self, weak swipe] in
        if let swipe = swipe { self?.completeLeftSwipe(swipe, timedOut: true) }
      }
    default: break
    }
  }

  @objc private func drag(_ pan: UIPanGestureRecognizer) {
    if pan === left {
      dragOfficial(pan)
      return
    }
    guard pan === closePan else { return }
    switch pan.state {
    case .began:
      stopAnimation()
      closingFrom = progress
    case .changed:
      update(closingFrom + direction * pan.translation(in: host).x / max(width, 1))
    case .ended, .cancelled, .failed:
      if pan.state == .ended {
        update(closingFrom + direction * pan.translation(in: host).x / max(width, 1))
      }
      // 2026-12-24 君迁令: 右滑收回阻力小点. Was: must drag past 50% of
      // drawer width or it springs back. Now a light swipe closes:
      // fling velocity in the closing direction, or drag past 22%.
      let closingVelocity = -direction * pan.velocity(in: host).x
      let shouldClose = pan.state == .ended
        ? (closingVelocity > 260 || progress < 0.78)
        : false
      animate(to: shouldClose ? 0 : 1)
    default: break
    }
  }
}
