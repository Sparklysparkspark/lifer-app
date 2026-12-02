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

// Progress follows the photo's scale exactly, then gives a little past the step.
check(near(GridMath.ratio(squares, fit, item: 4), (360.0 * 240 / (120 * 120)).squareRoot()), "ratio by area")
check(near(GridMath.progress(scale: 1.5, ratio: 2), 0.5), "half way out")
check(near(GridMath.progress(scale: 0.75, ratio: 0.5), 0.5), "half way in")
check(GridMath.progress(scale: 0.9, ratio: 2) == 0, "the wrong way stays at 0")
let past = GridMath.progress(scale: 4, ratio: 2)
check(past > 1 && past < 1.15, "past the step it gives a little, got \(past)")

// The ladder, and an aspect grid sitting at its column count.
let ladder = [1, 2, 3, 5, 7, 9, 12, 16]
check(GridMath.neighbour(3, columns: 3, ladder: ladder, fewer: true) == 2, "pinch out from 3")
check(GridMath.neighbour(16, columns: 16, ladder: ladder, fewer: false) == nil, "no step past 16")
check(GridMath.neighbour(0, columns: 5, ladder: ladder, fewer: false) == 7, "aspect grid at 5 pinches in to 7")

print(failures == 0 ? "GridModel tests passed" : "\(failures) failed")
if failures > 0 { exit(1) }
