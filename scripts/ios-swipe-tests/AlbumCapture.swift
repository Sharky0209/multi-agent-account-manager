import UIKit
import WebKit

#if targetEnvironment(simulator)
/// Test-only host for the built Vite bundle. No injected CSS, remote
/// navigation, live credentials, or dependency on a running dev server.
final class AlbumCapture: UIViewController, WKURLSchemeHandler, WKScriptMessageHandler, WKNavigationDelegate {
  let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  private var web: WKWebView!
  private var scene = ""
  private var palette: SharkyShellPalette?
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(red: 10/255, green: 33/255, blue: 51/255, alpha: 1)
    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(self, forURLScheme: "album")
    let controller = config.userContentController
    controller.add(self, name: "frameStatus")
    controller.add(self, name: "shellTheme")
    web = WKWebView(frame:view.bounds, configuration:config)
    web.navigationDelegate = self
    web.isOpaque = false
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(web)
    requestFrame()
  }

  // Use a single simulator process. Do not launch WebKit afresh for each
  // frame. A new document is loaded only after simctl has captured its
  // predecessor. Status files are per scene to exclude stale completions.
  private func requestFrame() {
    DispatchQueue.main.asyncAfter(deadline:.now() + 0.25) { [weak self] in self?.requestFrame() }
    guard let name = try? String(contentsOf:directory.appendingPathComponent("next-frame"), encoding:.utf8),
          name != scene, name.range(of:"^[a-z-]{1,32}$", options:.regularExpression) != nil,
          let source = try? String(contentsOf:directory.appendingPathComponent("fixture-\(name).js"), encoding:.utf8)
          else { return }
    scene = name
    palette = nil
    let controller = web.configuration.userContentController
    controller.removeAllUserScripts()
    controller.addUserScript(WKUserScript(source:source, injectionTime:.atDocumentStart, forMainFrameOnly:true))
    stage("loading")
    web.load(URLRequest(url:URL(string:"album://localhost/index.html?scene=\(name)")!))
  }

  private func stage(_ value:String) {
    try? value.write(to:directory.appendingPathComponent("stage-\(scene)"), atomically:true, encoding:.utf8)
  }
  func webView(_ webView:WKWebView, didCommit navigation:WKNavigation!) { stage("committed") }
  func webView(_ webView:WKWebView, didFinish navigation:WKNavigation!) { stage("finished") }
  func webView(_ webView:WKWebView, didFailProvisionalNavigation navigation:WKNavigation!, withError error:Error) {
    stage("provisional failure \((error as NSError).code)")
  }
  func webView(_ webView:WKWebView, didFail navigation:WKNavigation!, withError error:Error) {
    stage("navigation failure \((error as NSError).code)")
  }
  func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
    stage("content process terminated")
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let types = ["html":"text/html;charset=utf-8", "css":"text/css", "js":"text/javascript",
                 "mjs":"text/javascript", "png":"image/png", "svg":"image/svg+xml",
                 "woff2":"font/woff2", "woff":"font/woff", "ttf":"font/ttf", "ico":"image/x-icon"]
    let root = directory.appendingPathComponent("site").resolvingSymlinksInPath()
    guard let u = task.request.url, u.host == "localhost", let type = types[u.pathExtension] else {
      task.didFailWithError(URLError(.unsupportedURL)); return
    }
    let file = root.appendingPathComponent(u.path).standardizedFileURL.resolvingSymlinksInPath()
    guard file.path.hasPrefix(root.path + "/"), let body = try? Data(contentsOf:file) else {
      task.didFailWithError(URLError(.fileDoesNotExist)); return
    }
    let headers = ["Content-Type":type, "Access-Control-Allow-Origin":"*",
                   "Content-Security-Policy":"default-src album:; style-src album: 'unsafe-inline'; img-src album: data: blob:; media-src album: data: blob:; connect-src 'none'; object-src 'none'"]
    let response = HTTPURLResponse(url:u, statusCode:200, httpVersion:"HTTP/1.1", headerFields:headers)!
    task.didReceive(response)
    task.didReceive(body)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "album" else { return }
    if message.name == "shellTheme" {
      guard let text = message.body as? String,
            let command = try? JSONDecoder().decode(SharkyShellPalette.self, from: Data(text.utf8))
            else { return }
      palette = command
      command.apply(to: web)
      return
    }
    guard message.name == "frameStatus",
          let text = message.body as? String, text.count <= 2048,
          let result = try? JSONSerialization.jsonObject(with:Data(text.utf8)) as? [String:Any],
          result["name"] as? String == scene else { return }
    var report = result
    let dark = result["theme"] as? String == "dark"
    report["themeMode"] = palette?.mode ?? "unavailable"
    report["nativeTheme"] = traitCollection.userInterfaceStyle == .dark ? "dark" : "light"
    if result["ready"] as? Bool == true,
       palette?.effectiveDark != dark || (traitCollection.userInterfaceStyle == .dark) != dark ||
         (scene == "system" && (palette?.mode != "system" || overrideUserInterfaceStyle != .unspecified)) {
      report["ready"] = false
      report["error"] = "Manager and native appearance differ"
    }
    let url = directory.appendingPathComponent("frame-\(scene).json")
    if let data = try? JSONSerialization.data(withJSONObject:report, options:[.sortedKeys]) {
      try? data.write(to:url, options:.atomic)
    }
  }
}
#endif
