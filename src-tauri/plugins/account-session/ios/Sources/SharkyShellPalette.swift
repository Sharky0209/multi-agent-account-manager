import UIKit
import WebKit

/// The account manager's surrounding chrome. Never override a provider
/// page or the account controller, which owns its own navigation bar.
struct SharkyShellPalette: Decodable {
  let mode: String
  let effectiveDark: Bool

  private var style: UIUserInterfaceStyle {
    switch mode {
    case "dark": return .dark
    case "light": return .light
    // Release any previous override so prefers-color-scheme sees OS changes.
    default: return .unspecified
    }
  }

  func apply(to webView: WKWebView) {
    // Limit appearance changes to the presenting controller. A global window
    // override would also affect sheets, account views and camera previews.
    var current: UIResponder? = webView.superview
    while let view = current, !(view is UIViewController) { current = view.next }
    if let host = current as? UIViewController ?? webView.window?.rootViewController {
      if host.overrideUserInterfaceStyle != style {
        host.overrideUserInterfaceStyle = style
        host.setNeedsStatusBarAppearanceUpdate()
      }
    }
    let color = effectiveDark
      ? UIColor(red: 10/255, green: 33/255, blue: 51/255, alpha: 1)
      : UIColor(red: 220/255, green: 236/255, blue: 238/255, alpha: 1)
    webView.backgroundColor = color
    webView.scrollView.backgroundColor = color
    webView.superview?.backgroundColor = color
    if #available(iOS 15.0, *) { webView.underPageBackgroundColor = color }
  }
}
