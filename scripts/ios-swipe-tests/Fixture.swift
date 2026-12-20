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
  // Artificial, offline portraits exercise the image path without using
  // private profile photos. Match the native order (current, pinned, others).
  private lazy var accounts: [[String:Any]] = {
    let sky: [UIColor] = [.systemOrange,.systemTeal,.systemIndigo,.systemPurple,.systemPink,.systemGreen]
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let stamp = UIGraphicsImageRenderer(size: CGSize(width:44,height:44),format:format)
    let names = ["Muse A · 珊瑚", "Muse B · 海盐", "Muse C · 灯塔", "Muse D · 岸线",
                 "Muse E · 涟漪", "Muse F · 山巅", "Hark · 群岛", "GPT · 北极星",
                 "GPT · 鲸歌", "GPT · 帆影", "Muse · 潮汐观测与航线记录 · 长名称示例"]
    return names.enumerated().map { i, name -> [String:Any] in
      let image = stamp.pngData { drawing in
        let g = drawing.cgContext
        g.setShouldAntialias(false)
        g.setFillColor(sky[i % sky.count].cgColor)
        g.fill(CGRect(x:0,y:0,width:44,height:44))
        g.setFillColor(UIColor(red:1,green:0.88,blue:0.58,alpha:1).cgColor)
        g.fillEllipse(in:CGRect(x:CGFloat(3 + i % 3 * 11),y:5,width:14,height:14))
        g.setFillColor(UIColor(red:0.09,green:0.25,blue:0.43,alpha:1).cgColor)
        for x in stride(from:0,to:44,by:2) {
          let height = max(0,16 - abs(x - 12 - i % 4 * 6))
          g.fill(CGRect(x:CGFloat(x),y:CGFloat(30-height),width:2,height:CGFloat(height)))
        }
        g.setFillColor(UIColor(red:0.06,green:0.54,blue:0.65,alpha:1).cgColor)
        g.fill(CGRect(x:0,y:30,width:44,height:14))
        g.setFillColor(UIColor.white.cgColor)
        g.fill(CGRect(x:CGFloat(5 + i % 3 * 11),y:33,width:10,height:2))
      }
      let provider = i == 6 ? "Hark" : (7...9).contains(i) ? "Dot" : "Muse"
      return [
        "title":name, "providerId":provider.lowercased(), "detail":provider,
        "state":i == 7 ? "auth" : i == 5 ? "error" : i == 6 ? "unknown" : "online",
        "label":i == 7 ? "需重新登录" : i == 5 ? "需绑定节点" : i == 6 ? "待核验" : "在线",
        "current":i == 0, "warm":i < 3, "pinned":i < 3,
        "avatar":"data:image/png;base64," + image.base64EncodedString()
      ]
    }
  }()
  func resource(_ name: String, _ ext: String) -> String {
    try! String(contentsOf: Bundle.main.url(forResource: name, withExtension: ext)!, encoding: .utf8)
  }
  private var lastPan = "pending"
  @objc private func capturePan(_ pan: UIPanGestureRecognizer) {
    guard pan.state == .ended || pan.state == .cancelled || pan.state == .failed else { return }
    let end = Int(pan.location(in: host).x.rounded())
    let dx = Int(pan.translation(in: host).x.rounded())
    lastPan = "pan=\(pan.state.rawValue), end=\(end), translation=\(dx)"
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
    host.gestureRecognizers?.compactMap { $0 as? UIPanGestureRecognizer }.forEach {
      $0.addTarget(self, action: #selector(capturePan(_:)))
    }
    drawer.accountPanBegan = { [weak self] edge in self?.route = edge ? "edge" : "screen" }
    drawer.officialGestureBegan = { [weak self] in self?.status.text = "started" }
    drawer.request = { [weak self] mode, id in
      guard let self = self else { return }
      let sheet = self.host.subviews.flatMap { $0.subviews }.compactMap { $0 as? WKWebView }.first
      guard sheet?.bounds.width == self.host.bounds.width else { self.status.text = "wrong-width"; return }
      self.opened += 1
      self.status.text = "\(self.route)-\(mode)-\(self.opened)"
      self.drawer.receive(mode, ["requestId":id, "items":self.accounts])
      // Collect geometry only in the offline simulator host. A request is
      // not proof of an opened drawer. Distinguish a cancelled pan, an
      // empty document and an AX problem if the real row tap ever fails.
      guard let sheet = sheet else { return }
      let number = self.opened
      DispatchQueue.main.asyncAfter(deadline: .now()+1.8) { [weak self, weak sheet] in
        guard let self = self, let sheet = sheet, self.opened == number else { return }
        let left = Int(sheet.frame.minX.rounded())
        let hidden = sheet.superview?.isHidden ?? true
        sheet.evaluateJavaScript("""
          (() => {
            const rows = document.querySelectorAll('button.row')
            const box = rows[1]?.getBoundingClientRect()
            const hit = box && document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)
            return [rows.length, !!box && rows[1].contains(hit)].join(',')
          })()
          """) { [weak self] value, _ in
            guard let self = self, self.opened == number else { return }
            self.status.accessibilityValue = "sheet=\(left), hidden=\(hidden), rows/hit=\(value as? String ?? "unknown"), \(self.lastPan)"
          }
      }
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
      self?.runWorldSmokeIfRequested()
      self?.observeAnimationForTest()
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
      passWorldSmokeIfRequested()
    } else { status.text = text }
  }
}
