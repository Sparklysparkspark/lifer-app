// Layout math tests. Run from ios/: swiftc -o /tmp/grid-tests GridModel.swift Tests/main.swift && /tmp/grid-tests (from ios/)
import CoreGraphics
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
  if !ok {
    failures += 1
    print("FAIL line \(line): \(what)")
  }
}
func near(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.001 }

// 3 across, 120 pt squares: a heading (month 0), a full row, a heading (month 1), a short row.
let squares = GridModel(
  key: 3, width: 360, cell: 120, kind: [1, 0, 1, 0], height: [44, 120, 44, 120], first: [0, 0, 3, 3],
  count: [0, 3, 0, 2], month: [0, -1, 1, -1], widths: [])
check(squares.itemCount == 5, "five photos")
check(near(squares.total, 328), "total height")
check(squares.frame(of: 4) == CGRect(x: 120, y: 208, width: 120, height: 120), "second photo of the short row")
check(squares.headingFrame(month: 1) == CGRect(x: 0, y: 164, width: 360, height: 44), "second heading")
check(squares.headings == [0, 2], "heading rows in order")
check(squares.photo(near: 130, 50) == 1, "a point on the first row")
check(squares.photo(near: 10, 170) == 3, "a heading gives the photo below it")
check(squares.photo(near: 300, 250) == 4, "past a short row's end gives its last photo")
check(squares.photo(near: 0, 1000) == 4, "below everything gives the last photo")
check(squares.photos(from: 0, to: 100)! == (0, 2), "photos in the first rows")

// 1 across, photos in their own shape.
let fit = GridModel(
  key: 1, width: 360, cell: 0, kind: [0, 0, 0, 0, 0], height: [240, 360, 240, 240, 240], first: [0, 1, 2, 3, 4],
  count: [1, 1, 1, 1, 1], month: [-1, -1, -1, -1, -1], widths: [360, 360, 360, 360, 360])
check(fit.frame(of: 1) == CGRect(x: 0, y: 240, width: 360, height: 360), "a shaped photo's frame")

// Anchoring: photo 4 in 3 across sits at y 208 + top 50; with the fingers at view y 300 and half way down it,
// the 1 across grid scrolls so the same point of the photo is at 300.
let o = GridMath.anchoredOffset(fit, item: 4, u: 0.5, focusY: 300, top: 50, insetTop: 100, insetBottom: 0, viewHeight: 400)
check(near(o, 50 + 1080 + 120 - 300), "anchored offset keeps the point under the fingers, got \(o)")
let clamped = GridMath.anchoredOffset(fit, item: 0, u: 0, focusY: 300, top: 0, insetTop: 100, insetBottom: 0, viewHeight: 400)
check(near(clamped, -100), "offset never above the top inset")
let end = GridMath.anchoredOffset(fit, item: 4, u: 1, focusY: 0, top: 0, insetTop: 0, insetBottom: 20, viewHeight: 400)
check(near(end, fit.total + 20 - 400), "offset never past the bottom")

// Snapping a little past half way, either way, with room so a wobble does not snap back.
check(near(GridMath.ratio(squares, fit, item: 4), (360.0 * 240 / (120 * 120)).squareRoot()), "ratio by area")
check(!GridMath.snaps(scale: 1.2, ratio: 1.5) && GridMath.snaps(scale: 1.3, ratio: 1.5), "in snaps past 1.5^0.6")
check(!GridMath.snaps(scale: 0.81, ratio: 0.6) && GridMath.snaps(scale: 0.78, ratio: 0.6), "out snaps below 0.6^0.45")
check(!GridMath.snaps(scale: 1.3 / 1.5, ratio: 1 / 1.5), "just after a snap in, the way back is not yet reached")
check(!GridMath.snaps(scale: 0.79 / 0.6, ratio: 1 / 0.6), "just after a snap out, the way back is not yet reached")
// Keeping the anchor under the fingers, but never showing past the grid's sides once it fills the width.
check(GridMath.coveredX(want: 300, x: 100, scale: 2, width: 400) == 200, "pulled in so the left side stays covered")
check(GridMath.coveredX(want: 150, x: 100, scale: 2, width: 400) == 150, "free where it shows nothing past the sides")
check(GridMath.coveredX(want: 300, x: 100, scale: 0.8, width: 400) == 300, "a shrunken grid keeps the anchor exact")
check(GridMath.rubber(1.2) == 1.2 && GridMath.rubber(2.4) < 1.85 && GridMath.rubber(0.2) > 0.45, "rubber band")

// The transform draws the focus where it was and everything else scaled about it.
let tf = GridMath.transform(scale: 2, focus: CGPoint(x: 100, y: 300), shift: .zero, centre: CGPoint(x: 200, y: 400))
let drawn = { (p: CGPoint) in CGPoint(x: 200 + (p.x - 200) * tf.a + tf.tx, y: 400 + (p.y - 400) * tf.d + tf.ty) }
check(drawn(CGPoint(x: 100, y: 300)) == CGPoint(x: 100, y: 300), "the focus stays put")
check(drawn(CGPoint(x: 110, y: 300)) == CGPoint(x: 120, y: 300), "a point beside it moves twice as far")

// The spring settles without overshoot.
var x: CGFloat = 1, v: CGFloat = 0, low: CGFloat = 1
for _ in 0..<36 { GridMath.spring(&x, &v, dt: 1.0 / 120); low = min(low, x) }
check(abs(x) < 0.1 && low >= 0, "settles in 0.3 s without crossing, got \(x)")

// The ladder, and an aspect grid sitting at its column count.
let ladder = [1, 2, 3, 5, 7, 9, 12, 16]
check(GridMath.neighbour(3, columns: 3, ladder: ladder, fewer: true) == 2, "pinch out from 3")
check(GridMath.neighbour(16, columns: 16, ladder: ladder, fewer: false) == nil, "no step past 16")
check(GridMath.neighbour(0, columns: 5, ladder: ladder, fewer: false) == 7, "aspect grid at 5 pinches in to 7")

print(failures == 0 ? "GridModel tests passed" : "\(failures) failed")
if failures > 0 { exit(1) }
