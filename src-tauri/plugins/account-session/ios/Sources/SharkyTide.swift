import UIKit

/// A narrow native strip at the leading edge of the offline account page.
/// Geometry is a function of progress, so scrubbing backwards retraces the
/// same pixels. No screenshot, blur, per-particle view or idle timer.
@MainActor
final class SharkyTide: UIView {
  private let cutout = CAShapeLayer()
  private let ink = [UIColor(red:0.04,green:0.20,blue:0.29,alpha:1),
                     UIColor(red:0.06,green:0.40,blue:0.53,alpha:1),
                     UIColor(red:0.18,green:0.79,blue:0.88,alpha:1),
                     UIColor(red:0.56,green:0.95,blue:0.90,alpha:1),
                     UIColor(red:1,green:0.72,blue:0.37,alpha:1)]
  private let cell: CGFloat = 5
  private var offsets: [CGFloat] = []
  private var phase = 0
  private let margin: CGFloat = 80
  private weak var page: UIView?

  init() {
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isHidden = true
    accessibilityElementsHidden = true
    cutout.fillColor = UIColor.black.cgColor
  }

  required init?(coder: NSCoder) { nil }

  func hide() {
    if let page = page, page.layer.mask === cutout { page.layer.mask = nil }
    isHidden = true
    self.page = nil
  }

  func render(on sheet: UIView, progress: CGFloat) {
    guard progress > 0 && progress < 1 && !UIAccessibility.isReduceMotionEnabled &&
          sheet.bounds.width > 0 && sheet.bounds.height > 0 else { hide(); return }
    page = sheet
    isHidden = false
    let w = sheet.bounds.width, h = sheet.bounds.height
    frame = CGRect(x: (1-progress)*w-margin, y:0, width:margin+56, height:h)
    phase = Int(progress*w/cell)
    let flood = min(1, min(progress*10, (1-progress)*9))
    alpha = flood
    let teeth = CGMutablePath()
    teeth.move(to: CGPoint(x:w,y:0))
    offsets.removeAll(keepingCapacity:true)
    for row in 0..<Int(ceil(h/cell)) {
      let crest = 2.5 + 1.35*sin(CGFloat(row)*0.14 + progress*8)
      let noise = CGFloat((row*41 + (row*row)%37 + phase/3)%7)*0.5
      let dx = floor((crest+noise)*flood)*cell
      offsets.append(dx)
      let y = CGFloat(row)*cell
      // Vertical boundary in steps; keep the right side entirely opaque.
      if row > 0 { teeth.addLine(to:CGPoint(x:offsets[row-1],y:y)) }
      teeth.addLine(to:CGPoint(x:dx,y:y))
    }
    teeth.addLine(to:CGPoint(x:offsets.last ?? 0,y:h))
    teeth.addLine(to:CGPoint(x:w,y:h))
    teeth.closeSubpath()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cutout.frame = sheet.bounds
    cutout.path = teeth
    if sheet.layer.mask !== cutout { sheet.layer.mask = cutout }
    CATransaction.commit()
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard let g = UIGraphicsGetCurrentContext() else { return }
    g.setShouldAntialias(false)
    func pixel(_ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ color: Int, _ opacity: CGFloat) {
      g.setAlpha(opacity)
      g.setFillColor(ink[color].cgColor)
      g.fill(CGRect(x:x,y:y,width:size,height:size))
    }
    for (row, dx) in offsets.enumerated() {
      let seed = row*127 + (row*row)%53
      let x = margin+dx, y = CGFloat(row)*cell
      pixel(x,y,cell,0,0.92)
      pixel(x-cell,y,cell,(seed+phase/2)%6 == 0 ? 2 : 1,0.88)
      if seed%3 != 0 { pixel(x-2*cell,y,cell,1,0.55) }
      if seed%5 == 1 { pixel(x,y,3,3,0.9) }
      // A softer, slower wake behind the crest. Keep every speck within
      // the small drawing strip and away from the middle of the sheet.
      if seed%3 == 1 {
        let lag = (seed+phase/2)%7
        let end = min(x+CGFloat(lag+1)*cell, bounds.width-cell)
        pixel(end,y,lag<3 ? 3 : 2,seed%11 == 0 ? 4 : 2,CGFloat(8-lag)/20)
      }
      if seed%2 == 0 {
        let age = (seed+phase)%17
        let px = x - cell*CGFloat(age+2)
        // Rise then settle. Both directions follow the same arc on a
        // cancelled swipe; no time-based emitters or touch interception.
        let lift = age*(16-age)*(2+row%3)/45
        let py = y - cell*CGFloat(lift)
        let opacity = CGFloat(17-age)/18
        let shade = seed%17 == 0 ? 4 : (seed%3 == 1 ? 3 : 2)
        pixel(px,py,age>9 ? 2 : 4,shade,opacity)
        if seed%29 == 0 && age<10 {
          pixel(px-3,py,3,shade,opacity)
          pixel(px+4,py,3,shade,opacity)
          pixel(px,py-3,3,shade,opacity)
          pixel(px,py+4,3,shade,opacity)
        }
      }
    }

    // One small shoal leads the foam. Work in whole logical pixels and
    // use swipe distance for the tail, so reversal never leaves a trail.
    guard bounds.height >= 180 else { return }
    func fry(_ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ beat: Int, _ opacity: CGFloat) {
      func tile(_ u: Int, _ v: Int, _ index: Int) {
        pixel(x+CGFloat(u)*size, y+CGFloat(v)*size, size, index, opacity)
      }
      for u in 1...5 {
        tile(u, 1, u < 4 ? 3 : 2)
        tile(u, 2, u == 2 ? 0 : 2)
        tile(u, 3, 1)
      }
      tile(0,2,3)
      tile(3,0,2)
      tile(4,0,2)
      tile(6,2,2)
      let flick = (phase / 4 + beat) % 2
      tile(7,1+flick,2)
      if flick == 0 { tile(7,3,2) }
      tile(8,flick,3)
      tile(8,4-flick,1)
    }
    let depth = floor(bounds.height * 0.68)
    let bob = round(sin(CGFloat(phase)*0.18)*3)
    fry(18, depth+bob, 3, 0, 0.88)
    fry(52, depth-12-bob, 2, 1, 0.68)
  }
}
