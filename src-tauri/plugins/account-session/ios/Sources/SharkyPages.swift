import UIKit
import CoreText
import WebKit
import ObjectiveC

enum Ocean {
  private static let pixelName: String? = {
    guard let url = Bundle.main.url(forResource: "zpix", withExtension: "ttf"),
          let provider = CGDataProvider(url: url as CFURL), let font = CGFont(provider),
          let name = font.postScriptName else { return nil }
    CTFontManagerRegisterGraphicsFont(font, nil)
    return name as String
  }()
  static func font(_ size: CGFloat) -> UIFont {
    pixelName.flatMap { UIFont(name: $0, size: size) } ?? .monospacedSystemFont(ofSize: size, weight: .semibold)
  }
  static let sea = UIColor(red: 8/255, green: 20/255, blue: 35/255, alpha: 1)
  static let tile = UIColor(red: 15/255, green: 42/255, blue: 62/255, alpha: 1)
  static let cyan = UIColor(red: 111/255, green: 231/255, blue: 238/255, alpha: 1)
  static let orange = UIColor(red: 1, green: 185/255, blue: 93/255, alpha: 1)
  static func button(_ button: UIButton, accent: Bool = false) {
    button.backgroundColor = accent ? orange : tile
    button.setTitleColor(accent ? sea : cyan, for: .normal)
    button.titleLabel?.font = Ocean.font(15)
    button.titleLabel?.adjustsFontSizeToFitWidth = true
    button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 9, bottom: 8, right: 9)
    button.layer.borderWidth = 1.5
    button.layer.borderColor = (accent ? UIColor.systemOrange : cyan).cgColor
    button.layer.shadowColor = UIColor.black.cgColor
    button.layer.shadowOffset = CGSize(width: 0, height: 3)
    button.layer.shadowOpacity = 1
    button.layer.shadowRadius = 0
    button.setContentCompressionResistancePriority(.required, for: .horizontal)
  }
}

// WKWebView's editing responder supplies the form accessory. Scope the override
// to this web view's input responders, leaving native dialogs and the system
// keyboard (including IME candidate rows) untouched.
enum SharkyKeyboard {
  static func install(_ webView: WKWebView) {
    func clear(_ view: UIView) {
      view.inputAssistantItem.leadingBarButtonGroups = []
      view.inputAssistantItem.trailingBarButtonGroups = []
      guard view is UITextInput, let base = object_getClass(view) else { return }
      let name = NSStringFromClass(base)
      if name.hasPrefix("Sharky_NoAccessory_") { return }
      let subclassName = "Sharky_NoAccessory_" + name.replacingOccurrences(of: ".", with: "_")
      if let existing = NSClassFromString(subclassName) {
        object_setClass(view, existing)
      } else if let sub = objc_allocateClassPair(base, subclassName, 0) {
        let getter: @convention(block) (AnyObject) -> UIView? = { _ in nil }
        let sel = #selector(getter: UIResponder.inputAccessoryView)
        class_addMethod(sub, sel, imp_implementationWithBlock(getter), "@@:")
        objc_registerClassPair(sub)
        object_setClass(view, sub)
      }
      if view.isFirstResponder { view.reloadInputViews() }
    }
    clear(webView)
    for view in webView.scrollView.subviews { clear(view) }
  }
}

// All calls are on the main queue. The Rust manager supplies a monotonically
// increasing retention set. Each parked page keeps its own UUID data store.
final class SharkyPages: NSObject, WKNavigationDelegate {
  static let shared = SharkyPages()
  private var revision: UInt64 = 0
  private var keep = Set<String>()
  private var pages: [String: (WKWebView, MobileAccountSessionSpec)] = [:]

  func update(_ newRevision: UInt64, _ retained: [String]) {
    guard newRevision >= revision else { return }
    revision = newRevision
    keep = Set(retained)
    for key in Array(pages.keys) where !keep.contains(key) { discard(key, notify: false) }
  }

  func view(_ uuid: String) -> WKWebView? { pages[uuid]?.0 }

  func discard(_ uuid: String, notify: Bool = true) {
    guard let (page, _) = pages.removeValue(forKey: uuid) else { return }
    page.navigationDelegate = nil
    page.stopLoading()
    if notify { AccountSessionCoordinator.shared.emitReleased(uuid: uuid, revision: revision) }
  }

  func park(_ page: WKWebView, _ spec: MobileAccountSessionSpec) {
    page.endEditing(true)
    page.configuration.userContentController.removeScriptMessageHandler(forName: "diehaoDesktop")
    page.removeFromSuperview()
    page.uiDelegate = nil
    page.navigationDelegate = nil
    guard keep.contains(spec.uuid) else { page.stopLoading(); return }
    if let url = page.url, url.absoluteString != "about:blank",
       !AccountSessionCoordinator.shared.hostMatchesAllowed(url, allowedHosts: spec.allowedHosts) {
      page.stopLoading()
      AccountSessionCoordinator.shared.emitReleased(uuid: spec.uuid, revision: revision)
      return
    }
    page.navigationDelegate = self
    if #available(iOS 15.0, *) { page.setAllMediaPlaybackSuspended(true, completionHandler: nil) }
    pages[spec.uuid] = (page, spec)
  }

  func take(_ spec: MobileAccountSessionSpec) -> WKWebView? {
    guard let (page, old) = pages.removeValue(forKey: spec.uuid) else { return nil }
    guard old.providerId == spec.providerId, old.proxyUrl == spec.proxyUrl,
          old.timezone == spec.timezone, old.allowedHosts == spec.allowedHosts,
          old.museSidebarScript == spec.museSidebarScript,
          old.timezoneInitScript == spec.timezoneInitScript, old.desktopBridgeScript == spec.desktopBridgeScript,
          !spec.isColdStart else {
      page.stopLoading()
      return nil
    }
    page.navigationDelegate = nil
    if #available(iOS 15.0, *) { page.setAllMediaPlaybackSuspended(false, completionHandler: nil) }
    return page
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let entry = pages.values.first(where: { $0.0 === webView }) else {
      decisionHandler(.cancel)
      return
    }
    let safe = action.targetFrame?.isMainFrame == false ||
      AccountSessionCoordinator.shared.hostMatchesAllowed(action.request.url, allowedHosts: entry.1.allowedHosts)
    decisionHandler(safe ? .allow : .cancel)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if let id = pages.first(where: { $0.value.0 === webView })?.key { discard(id) }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { webViewWebContentProcessDidTerminate(webView) }
  }
}
