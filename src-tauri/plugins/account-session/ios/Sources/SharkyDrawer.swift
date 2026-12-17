import UIKit
import WebKit

/// The two edges are mutually exclusive. The right sheet never navigates to
/// the Internet. Left pans drive Muse itself, with an offline picker on failure.
final class SharkyDrawer: NSObject, UIGestureRecognizerDelegate, WKNavigationDelegate {
  private weak var host: UIView?
  private let overlay = UIView()
  private let shade = UIButton(type: .custom)
  private let sheet: WKWebView
  private let html: String
  private var ready = false
  private var left: UIScreenEdgePanGestureRecognizer!
  private var right: UIScreenEdgePanGestureRecognizer!
  private var closePan: UIPanGestureRecognizer!
  private var progress: CGFloat = 0
  private var mode = ""
  private var body: [String: Any]?
  private var requestId: UInt64 = 0
  private var watchdog: DispatchWorkItem?
  private var probing = false
  private var direction: CGFloat { mode == "accounts" ? -1 : 1 }
  private var width: CGFloat { min(380, (host?.bounds.width ?? 375) * 0.86) }
  var page: (() -> WKWebView?)?
  var request: ((String, UInt64) -> Void)?
  var choose: ((String, [String: Any], String) -> Void)?

  init(host: UIView, html: String) {
    self.host = host
    self.html = html
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    sheet = WKWebView(frame: .zero, configuration: config)
    super.init()
    left = edge(.left, in: host)
    right = edge(.right, in: host)
    closePan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    closePan.delegate = self
    sheet.addGestureRecognizer(closePan)
    overlay.isHidden = true
    overlay.accessibilityViewIsModal = true
    overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    overlay.clipsToBounds = true
    host.addSubview(overlay)
    overlay.addSubview(shade)
    overlay.addSubview(sheet)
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

  private func edge(_ side: UIRectEdge, in view: UIView) -> UIScreenEdgePanGestureRecognizer {
    let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(drag(_:)))
    pan.edges = side
    pan.delegate = self
    view.addGestureRecognizer(pan)
    return pan
  }

  func reset(muse: Bool) {
    if probing { script("cancel") }
    probing = false
    watchdog?.cancel()
    requestId += 1
    body = nil
    mode = ""
    progress = 0
    overlay.isHidden = true
    left.isEnabled = muse
    right.isEnabled = true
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

  func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard let pan = gesture as? UIPanGestureRecognizer else { return false }
    let v = pan.velocity(in: host)
    guard abs(v.x) > abs(v.y) else { return false }
    if pan === closePan { return !overlay.isHidden && direction * v.x < 0 }
    return overlay.isHidden && !probing && (pan === left ? v.x > 0 : v.x < 0)
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                         shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    return (gestureRecognizer === left || gestureRecognizer === right) &&
      otherGestureRecognizer === page?()?.scrollView.panGestureRecognizer
  }

  private func script(_ action: String, _ done: ((Int) -> Void)? = nil) {
    guard let web = page?() else { done?(-1); return }
    let js = "window.__sharkySidebar ? window.__sharkySidebar('\(action)',\(Double(progress))) : -1"
    web.evaluateJavaScript(js) { [weak self, weak web] result, _ in
      guard let self = self, let web = web, self.page?() === web else { return }
      done?((result as? NSNumber)?.intValue ?? -1)
    }
  }

  private func finishMuse(_ id: UInt64, _ remaining: Int) {
    guard probing && requestId == id else { return }
    script("finish") { [weak self] status in
      guard let self = self, self.probing, self.requestId == id else { return }
      if status == 1 {
        // A hidden menu template alone is not proof of an open drawer.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.20) { [weak self] in
          guard let self = self, self.requestId == id, self.probing else { return }
          self.script("visible") { [weak self] visible in
            guard let self = self, self.requestId == id, self.probing else { return }
            if visible == 1 { self.probing = false; self.mode = "" }
            else { self.fallback(id) }
          }
        }
        return
      }
      if remaining > 0 && status == 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
          self?.finishMuse(id, remaining - 1)
        }
      } else { self.fallback(id) }
    }
  }

  private func fallback(_ id: UInt64) {
    guard probing && requestId == id else { return }
    script("cancel")
    probing = false
    begin("sessions")
    animate(to: 1)
  }

  private func begin(_ panel: String) {
    guard let host = host else { return }
    host.endEditing(true)
    host.bringSubviewToFront(overlay)
    mode = panel
    progress = 0
    layout()
    overlay.isHidden = false
    fetch()
  }

  func accounts() {
    if probing { script("cancel"); probing = false }
    if !overlay.isHidden && mode == "accounts" { close(); return }
    begin("accounts")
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
    body = data
    paint()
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
  }

  private func animate(to value: CGFloat) {
    let id = requestId
    if value == 0 { watchdog?.cancel() }
    UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2, delay: 0,
                   options: [.beginFromCurrentState, .curveEaseOut], animations: {
      self.update(value)
    }) { _ in
      if self.progress == 0 && self.requestId == id {
        self.overlay.isHidden = true
        self.body = nil
        self.mode = ""
        self.requestId += 1
        self.paint()
      }
    }
  }

  @objc private func drag(_ pan: UIPanGestureRecognizer) {
    let opening = pan !== closePan
    switch pan.state {
    case .began:
      if pan === left {
        host?.endEditing(true)
        requestId += 1
        mode = "sessions"
        progress = 0
        probing = true
        script("start")
      } else if pan === right { begin("accounts") }
    case .changed:
      update((opening ? 0 : 1) + direction * pan.translation(in: host).x / max(width, 1))
      if probing { script("move") }
    case .ended, .cancelled, .failed:
      if pan.state == .ended {
        update((opening ? 0 : 1) + direction * pan.translation(in: host).x / max(width, 1))
      }
      let open = pan.state == .ended ? progress > 0.5 : !opening
      if probing {
        if open {
          let id = requestId
          progress = 1
          finishMuse(id, 8)
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.95) { [weak self] in self?.fallback(id) }
        } else {
          script("cancel")
          probing = false
          mode = ""
        }
      } else { animate(to: open ? 1 : 0) }
    default: break
    }
  }
}
