import CoreGraphics
import Foundation

/// One grid layout as JS built it (src/photos/gridData.ts): rows of photos or a month heading, each of known
/// height, so any photo's frame is arithmetic. Frames are relative to the first row's top.
struct GridModel {
  /// Column count, or 0 for the aspect-ratio grid.
  let key: Int
  let width: CGFloat
  /// Square side when every tile is a square of it; 0 when `widths` holds each photo's width.
  let cell: CGFloat
  let isHeading: [Bool]
  let height: [CGFloat]
  let first: [Int]
  let count: [Int]
  /// Index into the month list for a heading row, else -1.
  let month: [Int]
  let widths: [CGFloat]

  let offsets: [CGFloat]
  let total: CGFloat
  /// Row of each photo.
  let itemRow: [Int32]
  /// Left edge of each photo, when widths vary.
  let itemX: [CGFloat]
  /// Heading row of each month present.
  let headingRow: [Int: Int]
  /// The heading rows, top to bottom.
  let headings: [Int]

  init(
    key: Int, width: CGFloat, cell: CGFloat, kind: [Int], height: [Double], first: [Int], count: [Int],
    month: [Int], widths: [Double]
  ) {
    self.key = key
    self.width = width
    self.cell = cell
    self.isHeading = kind.map { $0 == 1 }
    self.height = height.map { CGFloat($0) }
    self.first = first
    self.count = count
    self.month = month
    self.widths = widths.map { CGFloat($0) }
    var offsets = [CGFloat]()
    offsets.reserveCapacity(height.count)
    var y: CGFloat = 0
    var rows = [Int32]()
    var xs = [CGFloat]()
    var headings = [Int: Int]()
    var headingRows = [Int]()
    for r in 0..<height.count {
      offsets.append(y)
      y += CGFloat(height[r])
      if kind[r] == 1 {
        headings[month[r]] = r
        headingRows.append(r)
        continue
      }
      var x: CGFloat = 0
      for i in first[r]..<(first[r] + count[r]) {
        rows.append(Int32(r))
        if cell == 0 {
          xs.append(x)
          x += i < widths.count ? CGFloat(widths[i]) : 0
        }
      }
    }
    self.offsets = offsets
    self.total = y
    self.itemRow = rows
    self.itemX = xs
    self.headingRow = headings
    self.headings = headingRows
  }

  var itemCount: Int { itemRow.count }

  func frame(of i: Int) -> CGRect {
    guard i >= 0, i < itemRow.count else { return .zero }
    let r = Int(itemRow[i])
    if cell > 0 {
      return CGRect(x: CGFloat(i - first[r]) * cell, y: offsets[r], width: cell, height: height[r])
    }
    return CGRect(x: itemX[i], y: offsets[r], width: widths[i], height: height[r])
  }

  func headingFrame(month m: Int) -> CGRect? {
    guard let r = headingRow[m] else { return nil }
    return CGRect(x: 0, y: offsets[r], width: width, height: height[r])
  }

  /// The last row starting at or above `y`.
  func row(at y: CGFloat) -> Int {
    var lo = 0
    var hi = offsets.count - 1
    if hi < 0 { return -1 }
    while lo < hi {
      let mid = (lo + hi + 1) >> 1
      if offsets[mid] <= y { lo = mid } else { hi = mid - 1 }
    }
    return lo
  }

  /// Rows that overlap `y0..<y1`.
  func rows(from y0: CGFloat, to y1: CGFloat) -> ClosedRange<Int>? {
    guard !offsets.isEmpty, y1 > 0, y0 < total else { return nil }
    return row(at: max(0, y0))...row(at: min(total - 0.001, y1))
  }

  /// The photo drawn at (x, y), else the first one below a heading, else the nearest end. -1 when empty.
  func photo(near x: CGFloat, _ y: CGFloat) -> Int {
    guard itemCount > 0 else { return -1 }
    if y < 0 { return 0 }
    if y >= total { return itemCount - 1 }
    var r = row(at: y)
    if isHeading[r] { r += 1 }
    guard r < offsets.count, !isHeading[r] else { return min(first[min(r, first.count - 1)], itemCount - 1) }
    let last = first[r] + count[r] - 1
    for i in first[r]...last where frame(of: i).maxX > x { return i }
    return last
  }

  /// The photos in rows overlapping `y0..<y1`, first and last.
  func photos(from y0: CGFloat, to y1: CGFloat) -> (Int, Int)? {
    guard let rows = rows(from: y0, to: y1) else { return nil }
    var a = -1
    var b = -1
    for r in rows where !isHeading[r] && count[r] > 0 {
      if a < 0 { a = first[r] }
      b = first[r] + count[r] - 1
    }
    return a < 0 ? nil : (a, b)
  }
}

enum GridMath {
  /// The content offset that puts point `u` (0 to 1 across the tile) of photo `i` at view height `focusY`,
  /// kept inside what the grid can scroll to. `top` is where the first row starts in the content.
  static func anchoredOffset(
    _ m: GridModel, item i: Int, u: CGFloat, focusY: CGFloat, top: CGFloat, insetTop: CGFloat,
    insetBottom: CGFloat, viewHeight: CGFloat
  ) -> CGFloat {
    let f = m.frame(of: i)
    let want = top + f.minY + u * f.height - focusY
    let maxOffset = max(-insetTop, top + m.total + insetBottom - viewHeight)
    return min(max(want, -insetTop), maxOffset)
  }

  /// How much bigger photo `i` is drawn in `b` than in `a` (by area), the scale a pinch needs to move one step.
  static func ratio(_ a: GridModel, _ b: GridModel, item i: Int) -> CGFloat {
    let fa = a.frame(of: i)
    let fb = b.frame(of: i)
    guard fa.width > 0, fa.height > 0 else { return 1 }
    return ((fb.width * fb.height) / (fa.width * fa.height)).squareRoot()
  }

  /// How far toward a step's size the grid scales before snapping to it, as a power of the step's ratio: a
  /// little past half way zooming in, sooner zooming out so the shrunken grid shows little. The two add up to
  /// more than 1, so the grid just after a snap is short of the way back and a wobble does not snap back.
  static let snapIn: CGFloat = 0.6
  static let snapOut: CGFloat = 0.45

  /// Whether the grid drawn at `scale` snaps to a neighbour whose photos are `ratio` times the size.
  static func snaps(scale: CGFloat, ratio: CGFloat) -> Bool {
    ratio > 1 ? scale >= pow(ratio, snapIn) : ratio < 1 ? scale <= pow(ratio, snapOut) : false
  }

  /// Where the anchor is drawn sideways (`want`, under the fingers) once the grid is `scale` times its width
  /// `width`, the anchor `x` points from its left: moved only as far as keeps a grid at least as wide as the view
  /// from showing past its sides.
  static func coveredX(want: CGFloat, x: CGFloat, scale: CGFloat, width: CGFloat) -> CGFloat {
    guard scale >= 1 else { return want }
    return min(max(want, width - scale * (width - x)), scale * x)
  }

  /// The fingers' scale, followed 1:1 between 0.6x and 1.6x and giving only a little beyond.
  static func rubber(_ x: CGFloat) -> CGFloat {
    x > 1.6 ? 1.6 + (x - 1.6) * 0.25 : x < 0.6 ? 0.6 - (0.6 - x) * 0.25 : x
  }

  /// The view transform that draws the grid `scale` times its size about `focus` and moved by `shift`, for a
  /// view whose centre is `centre` (a view transform turns about its centre).
  static func transform(scale: CGFloat, focus: CGPoint, shift: CGPoint, centre: CGPoint) -> CGAffineTransform {
    CGAffineTransform(
      a: scale, b: 0, c: 0, d: scale, tx: (1 - scale) * (focus.x - centre.x) + shift.x,
      ty: (1 - scale) * (focus.y - centre.y) + shift.y)
  }

  /// One step of a critically damped spring toward 0 (no bounce), settling in about 0.25 s.
  static func spring(_ x: inout CGFloat, _ v: inout CGFloat, dt: CGFloat, omega: CGFloat = 18) {
    v += (-2 * omega * v - omega * omega * x) * dt
    x += v * dt
  }

  /// The column count next to `key` on `ladder`: `fewer` pinches out. An aspect grid (0) sits at `columns`.
  static func neighbour(_ key: Int, columns: Int, ladder: [Int], fewer: Bool) -> Int? {
    if key == 0 {
      guard let i = ladder.firstIndex(of: columns) else { return nil }
      let j = fewer ? i - 1 : i + 1
      return ladder.indices.contains(j) ? ladder[j] : nil
    }
    guard let i = ladder.firstIndex(of: key) else { return nil }
    let j = fewer ? i - 1 : i + 1
    return ladder.indices.contains(j) ? ladder[j] : nil
  }
}
