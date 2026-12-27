import UIKit
import WebKit

struct PortraitArgs: Decodable {
  let uuid: String
  let entryUrl: String
  let proxyUrl: String?
  let timezoneInitScript: String?
  let script: String
}

// The same profile may already be the front page or a retained page. Never
// navigate, pause, take ownership of or evict one of those for an avatar.
// Only a cold profile needs a transient renderer. No JS bridge, no autoplay,
// no auto-approval, no popups and no redirects to a different login site.
@MainActor
final class SharkyPortrait: NSObject, WKNavigationDelegate {
  private static var jobs: [String: SharkyPortrait] = [:]
  private let args: PortraitArgs
  private let entry: URL
  private var complete: ((String) -> Void)?
  private var page: WKWebView?
  private var transient = false

  private init(_ args: PortraitArgs, _ entry: URL, _ done: @escaping (String) -> Void) {
    self.args = args
    self.entry = entry
    self.complete = done
    super.init()
  }

  static func cancel(_ uuid: String? = nil) {
    for job in Array(jobs.values) where uuid == nil || job.args.uuid == uuid {
      job.finish("")
    }
  }

  static func read(_ args: PortraitArgs, done: @escaping (String) -> Void) {
    guard jobs[args.uuid] == nil else { done(""); return }
    guard let uuid = UUID(uuidString: args.uuid),
          ["https://muse.ai/", "https://app.hark.com/"].contains(args.entryUrl),
          let entry = URL(string: args.entryUrl) else { done(""); return }
    let job = SharkyPortrait(args, entry, done)
    jobs[args.uuid] = job
    DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak job] in job?.finish("") }
    if let existing = AccountSessionCoordinator.shared.activeWebViewIfMatching(uuid: args.uuid) {
      job.page = existing
      job.sample()
    } else {
      job.start(uuid)
    }
  }

  private func allowed(_ url: URL?) -> Bool {
    guard let url = url, url.scheme == "https", let host = url.host?.lowercased(),
          let base = entry.host, url.user == nil, url.password == nil,
          url.port == nil || url.port == 443 else { return false }
    return host == base || host.hasSuffix("." + base)
  }

  private func start(_ id: UUID) {
    let store: WKWebsiteDataStore
    if #available(iOS 17.0, *) {
      store = WKWebsiteDataStore(forIdentifier: id)
      if let raw = args.proxyUrl, !raw.isEmpty {
        guard let cfg = AccountWebViewController.buildHttpConnectProxyConfig(raw: raw) else { finish(""); return }
        store.proxyConfigurations = [cfg]
      } else {
        store.proxyConfigurations = []
      }
    } else {
      guard args.proxyUrl?.isEmpty != false else { finish(""); return }
      store = .nonPersistent()
    }
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = store
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    if let tz = args.timezoneInitScript, !tz.isEmpty {
      configuration.userContentController.addUserScript(WKUserScript(source: tz, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }
    let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 780), configuration: configuration)
    page = wv
    transient = true
    wv.navigationDelegate = self
    store.httpCookieStore.getAllCookies { [weak self] existing in
      DispatchQueue.main.async {
        guard let self = self, self.complete != nil else { return }
        let saved = existing.isEmpty ? LegacyCookieVault.shared.loadCookies(uuid: self.args.uuid) : []
        guard !existing.isEmpty || !saved.isEmpty else { self.finish(""); return }
        let group = DispatchGroup()
        for cookie in saved {
          group.enter()
          store.httpCookieStore.setCookie(cookie) { group.leave() }
        }
        group.notify(queue: .main) { [weak self] in
          guard let self = self, let page = self.page else { return }
          page.load(URLRequest(url: self.entry, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
          self.sample()
        }
      }
    }
  }

  private func sample() {
    guard let page = page, complete != nil else { return }
    if allowed(page.url) {
      let scope = page.url
      page.evaluateJavaScript(args.script, in: nil, in: .defaultClient) { [weak self] result in
        guard let self = self, self.complete != nil else { return }
        guard self.page?.url == scope else { self.finish(""); return }
        if case .success(let value) = result, let data = value as? String, !data.isEmpty, data.utf8.count < 480000 {
          self.finish(data)
        } else {
          self.again()
        }
      }
    } else {
      again()
    }
  }

  private func again() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { [weak self] in self?.sample() }
  }

  private func finish(_ value: String) {
    guard let done = complete else { return }
    complete = nil
    if transient {
      page?.navigationDelegate = nil
      page?.stopLoading()
    }
    page = nil
    if Self.jobs[args.uuid] === self { Self.jobs.removeValue(forKey: args.uuid) }
    done(value)
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let ok = action.targetFrame?.isMainFrame == true && allowed(action.request.url)
    decisionHandler(ok ? .allow : .cancel)
    if !ok && action.targetFrame?.isMainFrame == true { finish("") }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { finish("") }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish("") }
}
