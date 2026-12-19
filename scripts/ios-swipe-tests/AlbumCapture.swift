import UIKit
import WebKit

#if targetEnvironment(simulator)
/// Test-only host for the built Vite bundle. No injected CSS, remote
/// navigation, live credentials, or dependency on a running dev server.
final class AlbumCapture: UIViewController, WKURLSchemeHandler, WKScriptMessageHandler {
  let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  private var web: WKWebView!
  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
  override func viewDidLoad() {
    super.viewDidLoad()
    overrideUserInterfaceStyle = .dark
    view.backgroundColor = UIColor(red: 10/255, green: 33/255, blue: 51/255, alpha: 1)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(self, forURLScheme: "album")
    let controller = config.userContentController
    let source = try! String(contentsOf: directory.appendingPathComponent("fixture.js"), encoding: .utf8)
    controller.addUserScript(WKUserScript(source:source, injectionTime:.atDocumentStart, forMainFrameOnly:true))
    controller.add(self, name: "frameStatus")
    web = WKWebView(frame:view.bounds, configuration:config)
    web.isOpaque = false
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(web)
    web.load(URLRequest(url:URL(string:"album://localhost/index.html")!))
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
                   "Content-Security-Policy":"default-src album:; style-src album: 'unsafe-inline'; img-src album: data: blob:; connect-src 'none'; object-src 'none'"]
    let response = HTTPURLResponse(url:u, statusCode:200, httpVersion:"HTTP/1.1", headerFields:headers)!
    task.didReceive(response)
    task.didReceive(body)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "album",
          let text = message.body as? String, text.count <= 2048 else { return }
    try? text.write(to:directory.appendingPathComponent("frame-status.json"), atomically:true, encoding:.utf8)
  }
}
#endif
