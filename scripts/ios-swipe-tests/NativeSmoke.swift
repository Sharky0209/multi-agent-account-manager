import UIKit
import WebKit

// Offline simulator checks only. This Swift file is compiled into SwipeCheck,
// never into the account plugin or the distributable iOS app.

extension Fixture {
  func mark(_ state: String) {
    let suffix = ProcessInfo.processInfo.arguments.contains("--skip-injection") ? "recovery" : "initial"
    let dir = FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
    try! (state + "\n").write(to: dir.appendingPathComponent("probe-"+suffix+".txt"),atomically:true, encoding:.utf8)
  }
  func runWorldSmokeIfRequested() {
    guard ProcessInfo.processInfo.arguments.contains("--smoke") else { return }
    mark("booted \(status.text ?? "")")
    let deadline = Date().addingTimeInterval(13.0)
    let edge = host.gestureRecognizers?.compactMap { $0 as? UIScreenEdgePanGestureRecognizer } ?? []
    precondition(edge.contains { $0.edges == .right })
    guard status.text == "ready" else { fatalError("bootstrap unavailable") }
    let expected: [(Double, Bool)] = [(0.16,false),(0.27,false),(0.38,false),(0.49,false),(0.68,true)]
    func checkRows() {
      mark("checking \(status.text ?? "") \(drawer.officialEvidence)")
      if status.text == "row-mounted", drawer.officialEvidence["action"] as? String == "visible",
         drawer.officialEvidence["status"] as? Int == 1 {
        web.evaluateJavaScript("document.querySelector('[data-session-id]').click()")
        return
      }
      guard Date() < deadline else { fatalError("check failed: \(drawer.officialEvidence)") }
      DispatchQueue.main.asyncAfter(deadline: .now()+0.10) { checkRows() }
    }
    func testControl(_ i: Int) {
      if i == expected.count {
        guard self.drawer.openOfficialFromMessages() else { fatalError("controller binding unavailable") }
        checkRows()
        return
      }
      let (y,want) = expected[i]
      mark("hit-test \(y)")
      self.web.callAsyncJavaScript(SharkyRightSwipe.hitTest, arguments: ["x":0.995,"y":y], in:nil, in:.defaultClient) { result in
        guard case .success(let output) = result, output as? Bool == want else {
          self.mark("unexpected hit \(y) \(result)")
          fatalError("Unexpected hit \(y): \(result)")
        }
        testControl(i+1)
      }
    }
    testControl(0)
  }
  func passWorldSmokeIfRequested() {
    if ProcessInfo.processInfo.arguments.contains("--smoke") {
      guard status.text == "verified-selection" else { fatalError("selection was never verified") }
      mark("PASS WKWebView")
      FileHandle.standardOutput.write(Data("PASS WKWebView world, hit tests, mounted row and selected conversation\n".utf8))
      exit(0)
    }
  }
}

extension Fixture {
  func observeAnimationForTest() {
    guard !ProcessInfo.processInfo.arguments.contains("--smoke"), ProcessInfo.processInfo.arguments.contains("--portal") else { return }
    var saved = false
    let link = Timer(timeInterval:0.025,repeats:true) { [weak self] timer in
      MainActor.assumeIsolated {
        guard let self = self else { timer.invalidate(); return }
        guard self.route == "edge" && self.opened == 1 else { return }
        let children = self.host.subviews.flatMap { $0.subviews }
        guard let sheet = children.compactMap({ $0 as? WKWebView }).first,
              let wave = children.compactMap({ $0 as? SharkyTide }).first else { return }
        let ratio = sheet.frame.minX / max(1,self.host.bounds.width)
        let mid = ratio>0.37 && ratio<0.55 && !saved && !wave.isHidden
        guard mid || (ratio==0 && saved && wave.isHidden) else { return }
        let image = UIGraphicsImageRenderer(bounds:self.host.bounds).image { _ in
          self.host.drawHierarchy(in:self.host.bounds,afterScreenUpdates:false)
        }
        let dir=FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
        try? image.pngData()?.write(to:dir.appendingPathComponent(mid ? "native-moving.png":"native-open.png"))
        if !mid { timer.invalidate() }
        saved=true
      }
    }
    RunLoop.main.add(link, forMode:.common)
  }
}
