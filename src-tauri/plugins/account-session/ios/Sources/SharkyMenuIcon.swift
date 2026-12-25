import UIKit
import WebKit

/// For sprite/canvas buttons only. Examine the upper-left corner in memory.
/// No image or pixel values leave this call. The result is a *hint* for
/// the document's guarded owner lookup, never a synthesized screen tap.
enum SharkyMenuIcon {
  private struct Bar {
    var left: Int
    var right: Int
    let top: Int
    var bottom: Int
    let light: Bool
    var width: Int { right - left }
    var middle: Int { (left + right) / 2 }
    var y: Int { (top + bottom) / 2 }
  }

  @MainActor static func locate(in page: WKWebView, region: CGRect? = nil, completion: @escaping (CGPoint?) -> Void) {
    let size = page.bounds.size
    guard size.width >= 150, size.height >= 150, !page.scrollView.isZooming else {
      completion(nil)
      return
    }
    let config = WKSnapshotConfiguration()
    let crop = region ?? CGRect(x: 0, y: 0, width: 96, height: 132)
    config.rect = crop
    config.afterScreenUpdates = true
    page.takeSnapshot(with: config) { [weak page] image, _ in
      guard page?.bounds.size == size, let pixels = image?.cgImage,
            let p = center(pixels, width: Int(crop.width.rounded()), height: Int(crop.height.rounded())) else { completion(nil); return }
      let point = region == nil ? p : CGPoint(x: crop.midX, y: crop.midY)
      completion(CGPoint(x: point.x / size.width, y: point.y / size.height))
    }
  }

  static func center(_ image: CGImage, width w: Int, height h: Int) -> CGPoint? {
    guard w >= 26, h >= 26 else { return nil }
    var rgba = [UInt8](repeating: 0, count: w*h*4)
    let drawn = rgba.withUnsafeMutableBytes { buffer -> Bool in
      let bitmap = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
      guard let ctx = CGContext(data: buffer.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                bytesPerRow: w*4, space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: bitmap) else { return false }
      ctx.interpolationQuality = .high
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    guard drawn else { return nil }
    let gray = (0..<(w*h)).map { index -> Int in
      let i = 4*index
      let r = Int(rgba[i]), g = Int(rgba[i+1]), b = Int(rgba[i+2])
      return (r*3 + g*6 + b) / 10
    }
    var bars: [Bar] = []
    // Narrow light or dark strokes with background on both sides. Long
    // dividers, type strokes, large solid rectangles and diagonals drop out.
    for y in 3..<(h-3) {
      var start = 0, previous = 0
      for x in 0...w {
        var sign = 0
        if x < w {
          let i = y*w + x
          let up = gray[i] - gray[i-3*w], down = gray[i] - gray[i+3*w]
          if min(up,down) > 46 { sign = 1 }
          if max(up,down) < -46 { sign = -1 }
        }
        if sign == previous { continue }
        if previous != 0 && (8...36).contains(x-start) {
          if let k = bars.lastIndex(where: { b in
            b.bottom == y-1 && b.light == (previous == 1) &&
              abs(b.left-start) <= 3 && abs(b.right-x) <= 3
          }) {
            bars[k].bottom = y
          } else {
            bars.append(Bar(left:start, right:x, top:y, bottom:y, light:previous == 1))
          }
        }
        start = x
        previous = sign
      }
    }
    bars = bars.filter { $0.bottom-$0.top <= 3 && $0.middle <= 76 && $0.y <= 122 }
    func compatible(_ a: Bar, _ b: Bar) -> Bool {
      a.light == b.light && (4...12).contains(b.y-a.y) &&
        (abs(a.left-b.left) <= 3 || abs(a.middle-b.middle) <= 2) &&
        max(a.width,b.width) >= 13 && max(a.width,b.width) <= 2*min(a.width,b.width)+2
    }
    var candidates: [CGPoint] = []
    for a in bars {
      if bars.contains(where: { compatible($0,a) }) { continue }
      guard let b = bars.first(where: { compatible(a,$0) }) else { continue }
      let c = bars.first { compatible(b,$0) && abs(($0.y-b.y)-(b.y-a.y)) <= 2 }
      let centerX = max(a.width,b.width) == a.width ? a.middle : b.middle
      let centerY = (a.y + (c ?? b).y) / 2
      let p = CGPoint(x:centerX,y:centerY)
      if !candidates.contains(where: { abs($0.x-p.x)<5 && abs($0.y-p.y)<6 }) { candidates.append(p) }
    }
    return candidates.count == 1 ? candidates.first : nil
  }
}
