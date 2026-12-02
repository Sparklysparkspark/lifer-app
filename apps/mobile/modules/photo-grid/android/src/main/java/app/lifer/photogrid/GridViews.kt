package app.lifer.photogrid

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.AbsoluteSizeSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.customview.widget.ExploreByTouchHelper
import kotlin.math.max

/** Colours and type sizes from the app's theme, so the native grid draws as the React one did. */
data class GridStyle(
  val canvas: Int = Color.WHITE,
  val placeholder: Int = Color.LTGRAY,
  val ink: Int = Color.BLACK,
  val muted: Int = Color.GRAY,
  val titleSize: Double = 20.0,
  val placeSize: Double = 15.0,
  val padding: Double = 20.0,
)

/** Hosts the React list header. React lays its children out itself, so this never moves them. */
class HeaderHost(context: Context) : ViewGroup(context) {
  override fun onMeasure(w: Int, h: Int) = setMeasuredDimension(MeasureSpec.getSize(w), MeasureSpec.getSize(h))

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit
}

/** A month heading: the month in bold and the place after it, bottom aligned like the React heading. */
class HeadingView(context: Context) : TextView(context) {
  init {
    gravity = Gravity.BOTTOM or Gravity.START
    maxLines = 2
    ellipsize = TextUtils.TruncateAt.END
    includeFontPadding = false
    ViewCompat.setAccessibilityHeading(this, true)
  }

  fun bind(title: String, place: String, style: GridStyle) {
    val d = resources.displayMetrics.density
    setBackgroundColor(style.canvas)
    setPadding((style.padding * d).toInt(), 0, (style.padding * d).toInt(), (6 * d).toInt())
    setTextSize(TypedValue.COMPLEX_UNIT_SP, style.titleSize.toFloat())
    val s = SpannableStringBuilder(title)
    s.setSpan(StyleSpan(Typeface.BOLD), 0, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    s.setSpan(ForegroundColorSpan(style.ink), 0, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    if (place.isNotEmpty()) {
      val at = s.length
      s.append("  ").append(place)
      val size = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, style.placeSize.toFloat(), resources.displayMetrics)
      s.setSpan(AbsoluteSizeSpan(size.toInt()), at, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      s.setSpan(ForegroundColorSpan(style.muted), at, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    text = s
    contentDescription = if (place.isEmpty()) title else "$title, $place"
  }
}

/**
 * One row of photos drawn as a single view (as Immich draws a timeline row), so a dense screen is a few dozen
 * views and a pinch's switch rebinds rows, not hundreds of tiles. Screen readers get each tile as a virtual node.
 */
@SuppressLint("ViewConstructor")
class RowView(private val grid: PhotoGridView) : View(grid.context) {
  private var model: GridModel? = null
  var first = 0
    private set
  var count = 0
    private set
  private var bitmaps = arrayOfNulls<Bitmap>(16)
  private var steps = IntArray(16)
  private var callbacks = arrayOfNulls<(Bitmap?) -> Unit>(16)
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
  private val src = Rect()
  private val dst = RectF()
  private val glyph = Path()
  private val glyphPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    setShadowLayer(2 * resources.displayMetrics.density, 0f, 0f, 0x80000000.toInt())
  }
  private val helper = Tiles()

  private val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true

    override fun onSingleTapUp(e: MotionEvent): Boolean {
      val k = tileAt(e.x)
      if (k >= 0) grid.tap(first + k)
      return true
    }
  })

  init {
    ViewCompat.setAccessibilityDelegate(this, helper)
  }

  fun bind(m: GridModel, row: Int) {
    unbind()
    model = m
    first = m.first[row]
    count = m.count[row]
    if (bitmaps.size < count) {
      bitmaps = arrayOfNulls(count)
      steps = IntArray(count)
      callbacks = arrayOfNulls(count)
    }
    for (k in 0 until count) load(k)
    helper.invalidateRoot()
    invalidate()
  }

  private fun load(k: Int) {
    val m = model ?: return
    val i = first + k
    val path = grid.pathOf(i) ?: return
    val f = m.frame(i)
    val step = GridMath.step(max(f.width, f.height))
    steps[k] = step
    val got = ThumbLoader.cached(path, step)
    bitmaps[k] = got?.first
    if (got?.second == true) return
    val done: (Bitmap?) -> Unit = { img ->
      callbacks[k] = null
      if (img != null) {
        bitmaps[k] = img
        invalidate()
      } else if (bitmaps[k] == null) {
        grid.ask(i)
      }
    }
    callbacks[k] = done
    ThumbLoader.load(path, step, ThumbLoader.VISIBLE, done)
  }

  /** Tiles that landed on disk since: decode them again. */
  fun reload(ready: Set<Int>) {
    var any = false
    for (k in 0 until count) if ((first + k) in ready && bitmaps[k] == null) {
      load(k)
      any = true
    }
    if (any) invalidate()
  }

  fun contains(i: Int) = model != null && i >= first && i < first + count

  /** Leaving the screen: stop decodes nobody else waits for, and let JS stop fetching what never arrived. */
  fun unbind() {
    if (model == null) return
    for (k in 0 until count) {
      val cb = callbacks[k]
      val path = grid.pathOf(first + k)
      if (cb != null && path != null) ThumbLoader.release(path, steps[k], cb)
      callbacks[k] = null
      if (bitmaps[k] == null) grid.left(first + k)
      bitmaps[k] = null
    }
    model = null
    count = 0
  }

  private fun tileAt(x: Float): Int {
    val m = model ?: return -1
    for (k in 0 until count) if (x < m.frame(first + k).right) return k
    return -1
  }

  override fun onTouchEvent(e: MotionEvent) = taps.onTouchEvent(e)

  override fun dispatchHoverEvent(e: MotionEvent) = helper.dispatchHoverEvent(e) || super.dispatchHoverEvent(e)

  // RecyclerView wraps each row's accessibility delegate; the provider itself keeps the tiles visible to TalkBack.
  override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider? =
    helper.getAccessibilityNodeProvider(this)?.provider as? AccessibilityNodeProvider

  fun focusTile(i: Int) {
    helper.getAccessibilityNodeProvider(this)
      ?.performAction(i - first, AccessibilityNodeInfoCompat.ACTION_ACCESSIBILITY_FOCUS, null)
  }

  override fun onDraw(canvas: Canvas) {
    val m = model ?: return
    val style = grid.style
    canvas.drawColor(style.canvas)
    val d = resources.displayMetrics.density
    val dense = m.key >= grid.denseFrom
    val gap = if (dense) 0.5f * d else d
    for (k in 0 until count) {
      val i = first + k
      if (i == grid.hiddenIndex) continue
      val f = m.frame(i)
      dst.set(f.left + gap, gap, f.right - gap, height - gap)
      val bmp = bitmaps[k]
      if (bmp == null) {
        paint.color = style.placeholder
        canvas.drawRect(dst, paint)
      } else {
        // Aspect fill: the middle of the picture in the tile's shape.
        val scale = max(dst.width() / bmp.width, dst.height() / bmp.height)
        val sw = (dst.width() / scale).toInt()
        val sh = (dst.height() / scale).toInt()
        src.set((bmp.width - sw) / 2, (bmp.height - sh) / 2, (bmp.width + sw) / 2, (bmp.height + sh) / 2)
        canvas.drawBitmap(bmp, src, dst, paint)
      }
      if (!dense && grid.isVideo(i)) drawPlay(canvas, dst, d)
    }
  }

  private fun drawPlay(canvas: Canvas, r: RectF, d: Float) {
    val s = 11 * d
    val x = r.right - 6 * d - s
    val y = r.bottom - 6 * d - s
    glyph.reset()
    glyph.moveTo(x + s * 0.15f, y)
    glyph.lineTo(x + s, y + s / 2)
    glyph.lineTo(x + s * 0.15f, y + s)
    glyph.close()
    canvas.drawPath(glyph, glyphPaint)
  }

  private inner class Tiles : ExploreByTouchHelper(this) {
    override fun getVirtualViewAt(x: Float, y: Float) = tileAt(x).let { if (it < 0) INVALID_ID else it }

    override fun getVisibleVirtualViews(ids: MutableList<Int>) {
      for (k in 0 until count) ids.add(k)
    }

    @Suppress("DEPRECATION")
    override fun onPopulateNodeForVirtualView(id: Int, node: AccessibilityNodeInfoCompat) {
      val m = model
      val f = if (m != null && id < count) m.frame(first + id) else Box(0, 0, 1, 1)
      node.contentDescription = grid.labelOf(first + id)
      node.className = "android.widget.ImageView"
      node.setBoundsInParent(Rect(f.left, 0, max(f.left + 1, f.right), max(1, height)))
      node.addAction(AccessibilityNodeInfoCompat.ACTION_CLICK)
      node.isClickable = true
    }

    override fun onPerformActionForVirtualView(id: Int, action: Int, args: Bundle?): Boolean {
      if (action != AccessibilityNodeInfoCompat.ACTION_CLICK || id >= count) return false
      grid.tap(first + id)
      return true
    }
  }
}
