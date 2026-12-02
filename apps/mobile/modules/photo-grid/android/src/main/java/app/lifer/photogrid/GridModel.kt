package app.lifer.photogrid

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** A tile's or row's box in pixels, relative to the first row's top. */
data class Box(val left: Int, val top: Int, val right: Int, val bottom: Int) {
  val width get() = right - left
  val height get() = bottom - top
}

/**
 * One grid layout as JS built it (src/photos/gridData.ts), in pixels: rows of photos or a month heading, so any
 * photo's frame is arithmetic. Edges are rounded from the running point total so rows never drift apart.
 */
class GridModel(
  /** Column count, or 0 for the aspect-ratio grid. */
  val key: Int,
  /** Square side in points when every tile is square; 0 when `widths` holds each photo's width. */
  private val cell: Double,
  kind: List<Int>,
  height: List<Double>,
  val first: IntArray,
  val count: IntArray,
  /** Index into the month list for a heading row, else -1. */
  val month: IntArray,
  private val widths: List<Double>,
  private val density: Float,
) {
  val isHeading = BooleanArray(kind.size) { kind[it] == 1 }
  val rows = height.size
  val rowTop = IntArray(rows)
  val rowHeight = IntArray(rows)
  val total: Int
  private val itemRow: IntArray
  /** Left edge of each photo in points, when widths vary. */
  private val itemX: DoubleArray
  /** Heading row of each month present. */
  val headingRow = HashMap<Int, Int>()

  init {
    var y = 0.0
    var n = 0
    for (r in 0 until rows) if (!isHeading[r]) n += count[r]
    itemRow = IntArray(n)
    itemX = DoubleArray(if (cell == 0.0) n else 0)
    for (r in 0 until rows) {
      rowTop[r] = px(y)
      y += height[r]
      rowHeight[r] = px(y) - rowTop[r]
      if (isHeading[r]) {
        headingRow[month[r]] = r
        continue
      }
      var x = 0.0
      for (i in first[r] until first[r] + count[r]) {
        if (i >= n) break
        itemRow[i] = r
        if (cell == 0.0) {
          itemX[i] = x
          x += widths.getOrElse(i) { 0.0 }
        }
      }
    }
    total = px(y)
  }

  private fun px(points: Double) = (points * density).roundToInt()

  val itemCount get() = itemRow.size

  fun rowOf(i: Int) = itemRow[i]

  fun frame(i: Int): Box {
    if (i < 0 || i >= itemRow.size) return Box(0, 0, 0, 0)
    val r = itemRow[i]
    val x0 = if (cell > 0) (i - first[r]) * cell else itemX[i]
    val w = if (cell > 0) cell else widths.getOrElse(i) { 0.0 }
    return Box(px(x0), rowTop[r], px(x0 + w), rowTop[r] + rowHeight[r])
  }

  /** The last row starting at or above `y`. */
  fun rowAt(y: Int): Int {
    var lo = 0
    var hi = rows - 1
    if (hi < 0) return -1
    while (lo < hi) {
      val mid = (lo + hi + 1) ushr 1
      if (rowTop[mid] <= y) lo = mid else hi = mid - 1
    }
    return lo
  }

  /** The photo drawn at (x, y), else the first one below a heading, else the nearest end. -1 when empty. */
  fun photoNear(x: Int, y: Int): Int {
    if (itemCount == 0) return -1
    if (y < 0) return 0
    if (y >= total) return itemCount - 1
    var r = rowAt(y)
    if (isHeading[r]) r += 1
    if (r >= rows || isHeading[r]) return min(first[min(r, rows - 1)], itemCount - 1)
    val last = first[r] + count[r] - 1
    for (i in first[r]..last) if (frame(i).right > x) return i
    return last
  }

  /** First and last photo in rows overlapping `y0 until y1`, or null. */
  fun photos(y0: Int, y1: Int): Pair<Int, Int>? {
    if (rows == 0 || y1 <= 0 || y0 >= total) return null
    var a = -1
    var b = -1
    for (r in rowAt(max(0, y0))..rowAt(min(total - 1, y1))) {
      if (isHeading[r] || count[r] == 0) continue
      if (a < 0) a = first[r]
      b = first[r] + count[r] - 1
    }
    return if (a < 0) null else a to b
  }
}

/** Pinch and scroll arithmetic, kept apart from the view so it is unit tested. */
object GridMath {
  /**
   * The scroll that puts point `u` (0 to 1 down the tile) of photo `i` at view height `focusY`, kept inside what
   * the grid can scroll to. Scroll 0 is the header's top at `padTop`; rows start `top` below it.
   */
  fun anchoredScroll(m: GridModel, i: Int, u: Float, focusY: Float, top: Int, padTop: Int, padBottom: Int, viewHeight: Int): Int {
    val f = m.frame(i)
    val want = (padTop + top + f.top + u * f.height - focusY).roundToInt()
    return clampScroll(want, m, top, padTop, padBottom, viewHeight)
  }

  fun maxScroll(m: GridModel, top: Int, padTop: Int, padBottom: Int, viewHeight: Int) =
    max(0, top + m.total + padTop + padBottom - viewHeight)

  fun clampScroll(y: Int, m: GridModel, top: Int, padTop: Int, padBottom: Int, viewHeight: Int) =
    min(max(y, 0), maxScroll(m, top, padTop, padBottom, viewHeight))

  /** How much bigger photo `i` is drawn in `b` than in `a` (by area): the scale one pinch step spans. */
  fun ratio(a: GridModel, b: GridModel, i: Int): Float {
    val fa = a.frame(i)
    val fb = b.frame(i)
    if (fa.width <= 0 || fa.height <= 0) return 1f
    return sqrt((fb.width.toFloat() * fb.height) / (fa.width.toFloat() * fa.height))
  }

  /**
   * Whether the grid drawn at `scale` steps to a neighbour whose photos are `ratio` times the size. Zooming in it
   * steps once the photo under the fingers reaches the neighbour's size; zooming out as soon as the grid would be
   * drawn smaller than the view. So the grid never shows a bare edge, and each step leaves 4% before stepping back.
   */
  fun steps(scale: Float, ratio: Float): Boolean =
    if (ratio > 1f) scale >= ratio * STEP_IN else if (ratio < 1f) scale <= STEP_OUT else false

  private const val STEP_IN = 1.02f
  private const val STEP_OUT = 0.98f

  /** The column count next to `key` on `ladder`: `fewer` pinches out. An aspect grid (0) sits at `columns`. */
  fun neighbour(key: Int, columns: Int, ladder: List<Int>, fewer: Boolean): Int? {
    val i = ladder.indexOf(if (key == 0) columns else key)
    if (i < 0) return null
    return ladder.getOrNull(if (fewer) i - 1 else i + 1)
  }

  /** Short-side pixel steps a thumbnail is decoded at, so a pinch reuses decodes. */
  val steps = intArrayOf(96, 192, 384, 768)

  fun step(sidePx: Int): Int = steps.firstOrNull { it >= sidePx } ?: steps.last()

  /** The largest power-of-two subsample that keeps the short side at least `step`. */
  fun sampleSize(w: Int, h: Int, step: Int): Int {
    var s = 1
    while (min(w, h) / (s * 2) >= step) s *= 2
    return s
  }

  /** A thumbnail's file: `<dir>/<id with every ~ as _>.img` (src/media/cache.ts mediaPath). */
  fun thumbPath(dir: String, id: String) = "$dir/${id.replace('~', '_')}.img"
}
