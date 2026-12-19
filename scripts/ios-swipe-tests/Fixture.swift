import UIKit
import WebKit

// Only the host and page data are fixtures. The two native recognizers,
// nonce-bound script, right drawer HTML, animation and selection are shipped code.
enum Ocean {
  static let cyan = UIColor.cyan
  static let sea = UIColor.black
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(_ application: UIApplication,
                   didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    let main = UIWindow(frame: UIScreen.main.bounds)
    #if targetEnvironment(simulator)
    if ProcessInfo.processInfo.arguments.contains("--album") {
      main.rootViewController = AlbumCapture()
    } else {
      main.rootViewController = Fixture()
    }
    #else
    main.rootViewController = Fixture()
    #endif
    window = main
    main.makeKeyAndVisible()
    return true
  }
}

final class Fixture: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {
  let host = UIView()
  let status = UILabel()
  let toggle = UIButton(type: .system)
  var drawer: SharkyDrawer!
  var web: WKWebView!
  var route = "button"
  var opened = 0
  func resource(_ name: String, _ ext: String) -> String {
    try! String(contentsOf: Bundle.main.url(forResource: name, withExtension: ext)!, encoding: .utf8)
  }
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .white
    status.accessibilityIdentifier = "state"
    status.text = "boot"
    status.textColor = .black
    status.adjustsFontSizeToFitWidth = true
    toggle.setTitle("Switch", for: .normal)
    toggle.addTarget(self, action: #selector(button), for: .touchUpInside)
    view.addSubview(status)
    view.addSubview(toggle)
    view.addSubview(host)
    let source = resource("muse_sidebar", "js")
    drawer = SharkyDrawer(host: host, html: resource("drawer","html"))
    drawer.page = { [weak self] in self?.web }
    drawer.accountPage = drawer.page
    drawer.accountPanBegan = { [weak self] edge in self?.route = edge ? "edge" : "screen" }
    drawer.officialGestureBegan = { [weak self] in self?.status.text = "started" }
    drawer.request = { [weak self] mode, id in
      guard let self = self else { return }
      let sheet = self.host.subviews.flatMap { $0.subviews }.compactMap { $0 as? WKWebView }.first
      guard sheet?.bounds.width == self.host.bounds.width else { self.status.text = "wrong-width"; return }
      self.opened += 1
      self.status.text = "\(self.route)-\(mode)-\(self.opened)"
      self.drawer.receive(mode, ["requestId":id,"items":[
        ["title":"Test row","state":"online","detail":"Muse"],
        ["title":"Muse · 珊瑚","state":"online","detail":"Muse"],
        ["title":"Dot · 海盐","state":"online","detail":"Dot"],
        ["title":"Hark · 灯塔","state":"unknown","detail":"Hark"]
      ]])
    }
    drawer.choose = { [weak self] _, row, _ in self?.status.text = row["title"] as? String }
    drawer.officialUnavailable = { [weak self] in
      self?.status.text = "failed: \(self?.drawer.officialEvidence ?? [:])"
      print("Failed:", self?.drawer.officialEvidence ?? [:])
    }
    drawer.reset(muse: true, source: source)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let user = config.userContentController
    user.add(self, name: "result")
    // Reproduce the previous page-world exception before the real bridge.
    user.addUserScript(WKUserScript(source:"void Intl.DateTimeFormat.prototype.format",
                                   injectionTime:.atDocumentStart, forMainFrameOnly:true))
    if !ProcessInfo.processInfo.arguments.contains("--skip-injection") {
      SharkyDrawer.installSidebar(source, into: user)
    }
    web = WKWebView(frame:.zero, configuration:config)
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.navigationDelegate = self
    web.allowsBackForwardNavigationGestures = false
    host.addSubview(web)
    // Simulated request provides a top-frame origin without a network request.
    let args = ProcessInfo.processInfo.arguments
    let portal = args.contains("--portal")
    let request = URLRequest(url: URL(string:portal ? "https://muse.ai/" : "https://muse.ai/chat/local")!)
    var document = resource(portal ? "portal" : "fixture", "html")
    if args.contains("--canvas") {
      document += """
        <script>
          const canvas=document.createElement('canvas');
          canvas.width=24; canvas.height=24;
          toggle.replaceChildren(canvas);
          const ink=canvas.getContext('2d');
          ink.fillStyle='#f4fcff';
          ink.fillRect(2,4,20,2); ink.fillRect(2,11,20,2); ink.fillRect(2,18,14,2);
        </script>
        """
    }
    if args.contains("--svg-button") {
      document += """
        <script>
          const glyph=toggle.querySelector('svg');
          glyph.removeAttribute('aria-hidden');
          glyph.setAttribute('role','button');
          glyph.setAttribute('aria-label','Open chat list');
          glyph.addEventListener('click',()=>toggle.click());
          toggle.replaceWith(glyph);
        </script>
        """
    }
    if args.contains("--learn") {
      document += """
        <script>
          toggle.setAttribute('aria-label','Unknown control');
          toggle.innerHTML='<i style="width:22px;height:22px;border-radius:50%;background:teal"></i>';
        </script>
        """
    }
    web.loadSimulatedRequest(request, responseHTML:document)
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let w = view.bounds.width
    status.frame = CGRect(x:16, y:62, width:w-120, height:44)
    toggle.frame = CGRect(x:w-100, y:62, width:90, height:44)
    host.frame = CGRect(x:0, y:110, width:w, height:view.bounds.height-110)
    web.frame = host.bounds
    drawer.layout()
  }
  @objc func button() {
    route = "button"
    drawer.accounts()
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    status.text = "web-process-terminated"
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    status.text = "navigation-error-\((error as NSError).code)"
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    status.text = "provisional-error-\((error as NSError).code)"
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    drawer.prepareOfficialDocument(view)
    // Order this check on the same WK evaluation queue as preparation.
    SharkyDrawer.evaluate("typeof window.__sharkySidebar", on:view) { [weak self] value, _ in
      self?.status.text = (value as? String) == "function" ? "ready" : "missing"
    }
  }
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let text = message.body as? String else { return }
    if text == "selected" {
      // The first selection in this case follows an actual tap, not a pan.
      if ProcessInfo.processInfo.arguments.contains("--learn"), drawer.officialEvidence["status"] == nil {
        SharkyDrawer.evaluate("JSON.parse(window.__sharkySidebarReport()).phase", on:web) { [weak self] value, _ in
          self?.status.text = value as? String
        }
        return
      }
      let raster = ProcessInfo.processInfo.arguments.contains("--canvas")
      let found = !raster || drawer.officialEvidence["cornerBars"] as? Bool == true
      let ok = found && drawer.officialEvidence["status"] as? Int == 1 && drawer.officialEvidence["action"] as? String == "visible"
      status.text = ok ? "verified-selection" : "unverified"
    } else { status.text = text }
  }
}
