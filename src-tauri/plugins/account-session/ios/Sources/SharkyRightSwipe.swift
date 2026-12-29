import UIKit
import WebKit

/// UIKit resolves one left pan to either the current Muse conversation
/// sheet or the account switcher, even if a WK scroller cancels DOM touches.
@MainActor
final class SharkyRightSwipe: NSObject, UIGestureRecognizerDelegate {
  private let edge = UIScreenEdgePanGestureRecognizer()
  private let full = UIPanGestureRecognizer()
  private weak var host: UIView?
  private var origin = CGPoint.zero
  private var downX: CGFloat = 0
  private weak var trackingPage: WKWebView?
  private weak var owner: UIPanGestureRecognizer?
  private var serial: UInt64 = 0
  private var distance: CGFloat = 0
  private var opened = false
  private var released = false
  private var commit = false
  private var sidebarToken: String?
  private var closeSidebar = false
  private var downY: CGFloat = 0

  var currentPage: (() -> WKWebView?)?
  var begin: ((Bool) -> Bool)?
  var move: ((CGFloat) -> Void)?
  var end: ((Bool) -> Void)?

  init(host: UIView) {
    self.host = host
    super.init()
    edge.edges = .right
    for gesture in [edge, full] {
      gesture.maximumNumberOfTouches = 1
      gesture.cancelsTouchesInView = false
      gesture.delaysTouchesBegan = false
      gesture.delegate = self
      gesture.addTarget(self, action: #selector(drag(_:)))
      host.addGestureRecognizer(gesture)
    }
    // Preserve the working screen-edge path. The regular pan also covers
    // devices on which UIKit doesn't grant the system edge to this window.
    full.require(toFail: edge)
  }

  func invalidate() {
    serial &+= 1
    owner = nil
    trackingPage = nil
    if opened { end?(false) }
    opened = false
    released = false
    commit = false
    sidebarToken = nil
    closeSidebar = false
    distance = 0
  }

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let host = host, let web = currentPage?(), owner == nil,
          let target = touch.view, target.isDescendant(of: web) || target === web else { return false }
    var parent: UIView? = target
    while let node = parent, node !== web {
      if node is UIControl { return false }
      parent = node.superview
    }
    let point = touch.location(in: web)
    guard web.bounds.contains(point), host.bounds.width > 0,
          web.bounds.width > 0, web.bounds.height > 0 else { return false }
    downX = touch.location(in: host).x
    downY = touch.location(in: host).y
    origin = CGPoint(x: (point.x - web.bounds.minX) / web.bounds.width,
                     y: (point.y - web.bounds.minY) / web.bounds.height)
    return true
  }

  // Prefer actual travel to instantaneous velocity on a curved thumb stroke.
  static func accepts(_ pan: UIPanGestureRecognizer, in host: UIView, direction: CGFloat) -> Bool {
    let delta = pan.translation(in: host)
    let p = max(abs(delta.x), abs(delta.y)) >= 6 ? delta : pan.velocity(in: host)
    return direction * p.x > 0 && abs(p.x) >= (direction > 0 ? 0.60 : 0.70) * abs(p.y)
  }

  func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard let host = host, let pan = gesture as? UIPanGestureRecognizer,
          owner == nil, currentPage?() != nil else { return false }
    return Self.accepts(pan, in: host, direction: -1)
  }

  func gestureRecognizer(_ gesture: UIGestureRecognizer,
                         shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    // Avoid waiting for a vertical web scroll or cancelling a horizontal
    // carousel before the isolated point check returns.
    // currentPage stops offering a new gesture as soon as the overlay
    // appears. Keep an already accepted touch paired to its original page.
    guard let web = trackingPage ?? currentPage?(), let view = other.view else { return false }
    return view === web || view.isDescendant(of: web)
  }

  private func paint() {
    if let token = sidebarToken {
      guard released else { return }
      if closeSidebar, let web = trackingPage, currentPage?() === web {
        web.callAsyncJavaScript("return window.__sharkySidebarDismiss?.(token) ?? false",
                                arguments: ["token":token], in: nil, in: SharkyDrawer.sidebarWorld) { _ in }
      }
      invalidate()
      return
    }
    guard opened else { return }
    move?(distance)
    if released {
      let show = commit
      opened = false
      invalidate()
      end?(show)
    }
  }

  @objc private func drag(_ pan: UIPanGestureRecognizer) {
    guard let host = host else { return }
    if pan.state == .began {
      guard owner == nil, let page = currentPage?() else { return }
      owner = pan
      trackingPage = page
      serial &+= 1
      let id = serial, url = page.url, size = page.bounds.size
      let start = origin
      let route = """
        const sheet = window.__sharkySidebarCapture?.(x,y);
        if (sheet != null) return sheet;
        """ + "\n" + Self.hitTest
      page.callAsyncJavaScript(route, arguments: ["x": Double(start.x), "y": Double(start.y)],
                               in: nil, in: SharkyDrawer.sidebarWorld) { [weak self, weak page] result in
        guard let self = self, self.serial == id else { return }
        guard let page = page, self.currentPage?() === page, page.url == url,
              page.bounds.size == size else { self.invalidate(); return }
        let allowed: Bool
        switch result {
        case .success(let value):
          if let token = value as? String {
            self.sidebarToken = token
            self.paint()
            return
          }
          allowed = (value as? Bool) == true
        case .failure:
          // Keep the physical edge usable if the web process itself is
          // unavailable. Never broaden that fallback to the full-screen pan.
          allowed = self.owner === self.edge && !page.scrollView.isZooming &&
            page.scrollView.contentSize.width <= page.bounds.width + 2
        }
        guard allowed, self.begin?(self.owner === self.edge) == true else { self.invalidate(); return }
        self.opened = true
        self.paint()
      }
      // A hung process cannot open a drawer after the user has moved on.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
        if let self = self, self.serial == id, !self.opened, self.sidebarToken == nil { self.invalidate() }
      }
    }
    guard owner === pan else { return }
    if pan.state == .cancelled || pan.state == .failed { invalidate(); return }
    // Edge pans can discard the distance travelled before UIKit recognises
    // the drag. Measure both ends in the same stationary host instead.
    let dx = max(0, downX - pan.location(in: host).x)
    // A gesture starting in the left third cannot travel half a screen.
    // Use the distance available to that finger; keep a small intent floor.
    let travel = max(40, downX)
    distance = min(1, dx / max(1, host.bounds.width))
    released = pan.state == .ended
    let dy = abs(pan.location(in: host).y - downY)
    closeSidebar = released && dx >= max(min(44, max(24, downX * 0.52)), dy * 0.65)
    let threshold = min(76, host.bounds.width * 0.19, max(24, travel * 0.45))
    commit = released && (dx >= threshold || (dx >= 48 && -pan.velocity(in: host).x >= 320))
    paint()
  }

  // Executed directly in WebKit's client world. The page cannot post an
  // account-switch request. Only the target chain matters, not another
  // editor that the chat UI keeps focused or touch-action on its root.
  static let hitTest = #"""
if (window !== window.top || document.documentElement.hasAttribute('data-sharky-sidebar-drag') ||
    document.getSelection()?.type === 'Range' ||
    Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.02) return false;
const px = x * innerWidth, py = y * innerHeight;
let node = document.elementFromPoint(px, py);
if (!node) return false;
while (node.shadowRoot) {
  const inside = node.shadowRoot.elementFromPoint?.(px, py);
  if (!inside || inside === node) break;
  node = inside;
}
const control = 'a,button,input,textarea,select,option,label,summary,iframe,audio,video,' +
  '[contenteditable]:not([contenteditable="false"]),[draggable=true],[role=button],[role=link],' +
  '[role=textbox],[role=searchbox],[role=combobox],[role=spinbutton],[role=checkbox],[role=radio],' +
  '[role=switch],[role=menuitem],[role=tab],[role=slider],[role=tablist],[role=scrollbar],' +
  '[data-carousel],[aria-roledescription=carousel]';
for (; node; node = node.parentElement || node.getRootNode().host) {
  if (node.matches(control) || node.isContentEditable) return false;
  const css = getComputedStyle(node);
  if (node.scrollWidth > node.clientWidth + 2 && /^(auto|scroll|overlay)$/.test(css.overflowX)) return false;
  if (/(?:^|\s)(?:pan-x|pan-left|pan-right)(?:\s|$)/.test(css.touchAction)) return false;
}
return true;
"""#
}
