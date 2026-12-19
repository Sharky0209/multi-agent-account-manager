import XCTest

final class Swipes: XCTestCase {
  let app = XCUIApplication()
  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }
  func expect(_ expected: String, timeout: Double = 5) {
    let label = app.staticTexts["state"]
    // Prefer the state already delivered when a native action returned.
    // An XCTest snapshot RPC can outlive the predicate wait on a loaded
    // simulator. Assert the actual state, not merely the waiter's status.
    if label.exists && label.label == expected { return }
    let wait = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", expected), object: label)
    let result = XCTWaiter.wait(for: [wait], timeout: timeout)
    guard result == .completed || result == .timedOut else {
      XCTFail("Interrupted while looking for \(expected): \(result)")
      return
    }
    XCTAssertEqual(label.exists ? label.label : "none", expected)
  }
  func start(_ recover: Bool = false, args: [String] = []) {
    app.launchArguments = args + (recover ? ["--skip-injection"] : [])
    app.launch()
    // Simulator provisioning and WebKit process startup can stall on a
    // shared runner. Keep that time separate from all post-gesture checks.
    let label = app.staticTexts["state"]
    let loaded = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == YES AND label != 'boot'"), object:label)
    if !label.exists || label.label == "boot" {
      _ = XCTWaiter.wait(for: [loaded], timeout: 75)
    }
    XCTAssertEqual(label.exists ? label.label : "none", "ready", "WebKit fixture did not finish its initial load")
  }
  func point(_ x: Double, _ y: Double) -> XCUICoordinate {
    let h = app.frame.height
    return app.coordinate(withNormalizedOffset: CGVector(dx:x, dy:(110+(h-110)*y)/h))
  }
  func drag(_ from: Double, _ to: Double, _ y: Double = 0.68) {
    point(from,y).press(forDuration:0.06, thenDragTo:point(to,y), withVelocity:.slow, thenHoldForDuration:0.06)
  }
  func verifyLeft() {
    drag(0.024,0.76)
    expect("row-mounted")
    Thread.sleep(forTimeInterval:0.45)
    point(0.37,0.27).tap()
    expect("verified-selection")
  }
  func testLeftWithBrokenPageScript() { start(); verifyLeft() }
  func testLeftRecoveryWithoutDocumentStart() { start(true); verifyLeft() }
  func testClosedDivAndUntaggedPortal() { start(args:["--portal"]); verifyLeft() }
  func testCanvasOpenerRequiresRealBars() { start(args:["--portal","--canvas"]); verifyLeft() }
  func testStandaloneSVGButton() { start(args:["--portal","--svg-button"]); verifyLeft() }
  func testVerifiedPhysicalTapThenPan() {
    start(args:["--portal","--learn"])
    point(34/app.frame.width,43/(app.frame.height-110)).tap()
    expect("row-mounted")
    Thread.sleep(forTimeInterval:0.55)
    point(0.37,0.27).tap()
    expect("manual-verified")
    verifyLeft()
  }
  func testStartInsideLeftQuarter() {
    start()
    drag(0.23,0.02)
    expect("screen-accounts-1")
    point(0.54, 145/(app.frame.height-110)).tap()
    expect("Test row")
  }
  func testNativeEdgeAndButton() {
    start(args:["--portal"])
    drag(0.995,0.17)
    expect("edge-accounts-1")
    point(0.56, 145/(app.frame.height-110)).tap()
    expect("Test row")
    app.buttons["Switch"].tap()
    expect("button-accounts-2")
  }
  func testFullScreenAndProtectedTargets() {
    start()
    for y in [0.16,0.27,0.38,0.49] {
      drag(y < 0.3 ? 0.39 : 0.80,0.03,y)
      expect("ready")
    }
    drag(0.75,0.15)
    expect("screen-accounts-1")
    point(0.54,145/(app.frame.height-110)).tap()
    expect("Test row")
  }
}
