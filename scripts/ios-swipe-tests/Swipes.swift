import XCTest

final class Swipes: XCTestCase {
  let app = XCUIApplication()
  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }
  func expect(_ expected: String, timeout: Double = 5) {
    let label = app.staticTexts["state"]
    let wait = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", expected), object: label)
    let result = XCTWaiter.wait(for: [wait], timeout: timeout)
    XCTAssertEqual(result, .completed, "Wanted \(expected), observed \(label.exists ? label.label : "none")")
  }
  func start(_ recover: Bool = false) {
    app.launchArguments = recover ? ["--skip-injection"] : []
    app.launch()
    expect("ready", timeout: 16)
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
  func testNativeEdgeAndButton() {
    start()
    drag(0.995,0.17)
    expect("edge-accounts-1")
    point(0.56, 145/(app.frame.height-110)).tap()
    expect("Test row")
    app.buttons["Switch"].tap()
    expect("button-accounts-2")
  }
  func testHalfAndProtectedTargets() {
    start()
    for y in [0.16,0.27,0.38,0.49] {
      drag(0.80,0.14,y)
      expect("ready")
    }
    drag(0.42,0.02)
    expect("ready")
    drag(0.75,0.15)
    expect("half-accounts-1")
  }
}
