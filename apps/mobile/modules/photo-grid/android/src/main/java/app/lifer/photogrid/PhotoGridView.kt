package app.lifer.photogrid

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.os.SystemClock
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * The photo grid as a RecyclerView of rows: JS sends the photos and each column count's rows (README.md), this
 * view scrolls, draws thumbnails from disk and pinches between column counts the way Immich's timeline does:
 * the photo under the fingers is found at the start, the grid scales around the fingers, the next level's
 * thumbnails around that photo are decoded before the switch, and the new level is scrolled so that photo stays
 * under the fingers.
 */
@SuppressLint("ViewConstructor")
class PhotoGridView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true

  private val onTap by EventDispatcher<Map<String, Any>>()
  private val onVisible by EventDispatcher<Map<String, Any>>()
  private val onGridScroll by EventDispatcher<Map<String, Any>>()
  private val onColumns by EventDispatcher<Map<String, Any>>()
  private val onThumbs by EventDispatcher<Map<String, Any>>()
  private val onRefresh by EventDispatcher<Map<String, Any>>()

  // Props
  var columns = 3
  var aspect = false
  var ladder = listOf(1, 2, 3, 5, 7, 9, 12, 16)
  var denseFrom = 12
  var insetTop = 0.0
  var insetBottom = 0.0
  var headerHeight = 0.0
  var pinchEnabled = false
  var refreshEnabled = false
  var refreshing = false
  var style = GridStyle()
    set(v) {
      if (v == field) return
      field = v
      setBackgroundColor(v.canvas)
      refresh.setColorSchemeColors(v.ink)
      refresh.setProgressBackgroundColorSchemeColor(v.placeholder)
      if (shown != null) rows.notifyDataSetChanged()
    }

  private val d = resources.displayMetrics.density
  private fun px(v: Double) = (v * d).roundToInt()

  // Data from JS
  private var ids: List<String> = emptyList()
  private var labels: List<String> = emptyList()
  private var video: List<Boolean> = emptyList()
  private var titles: List<String> = emptyList()
  private var places: List<String> = emptyList()
  private var paths: Array<String> = emptyArray()
  private val models = HashMap<Int, GridModel>()
  /** The grid on screen; null until its rows arrive. */
  private var shown: GridModel? = null
  /** The React header's height in pixels: rows start this far down the content. */
  private var top = 0
  private var pendingScroll: Int? = null
  /** The photo at the top of the view when the photos changed and where it was drawn: a sync that adds photos
   *  above leaves it there. */
  private var pendingAnchor: Pair<String, Int>? = null
  var hiddenIndex = -1
    private set

  val headerHost = HeaderHost(context)
  private val recycler = RecyclerView(context)
  private val refresh = SwipeRefreshLayout(context)
  private val lm = LinearLayoutManager(context)
  private val rows = Rows()

  private var lastScrollEvent = 0L
  private var trailingScroll = false
  private var lastVisible: Pair<Int, Int>? = null
  private val asked = HashSet<Int>()
  private val need = HashSet<Int>()
  private val drop = HashSet<Int>()
  private var thumbsQueued = false
  private var prefetched = IntRange.EMPTY
  private var prefetchModel: GridModel? = null

  init {
    recycler.layoutManager = lm
    recycler.adapter = rows
    recycler.clipToPadding = false
    recycler.itemAnimator = null
    // The scrubber's handle stands in for the scroll bar.
    recycler.isVerticalScrollBarEnabled = false
    recycler.overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    // A pinch to 16 across rebinds a few dozen rows at once.
    recycler.recycledViewPool.setMaxRecycledViews(ROW, 80)
    recycler.setItemViewCacheSize(4)
    recycler.addOnScrollListener(object : RecyclerView.OnScrollListener() {
      override fun onScrolled(rv: RecyclerView, dx: Int, dy: Int) {
        placeHeader()
        if (pinch != null) return
        emitScroll(false)
        emitVisible()
        if (dy != 0) prefetch(dy > 0)
      }

      override fun onScrollStateChanged(rv: RecyclerView, state: Int) {
        if (state == RecyclerView.SCROLL_STATE_IDLE) emitScroll(true)
      }
    })
    refresh.addView(recycler)
    refresh.isEnabled = false
    refresh.setOnRefreshListener { onRefresh(emptyMap()) }
    addView(refresh)
    addView(headerHost)
    setBackgroundColor(style.canvas)
  }

  // Children are placed here, not by LinearLayout: React lays out the header's own children.
  override fun onMeasure(widthSpec: Int, heightSpec: Int) {
    val w = MeasureSpec.getSize(widthSpec)
    val h = MeasureSpec.getSize(heightSpec)
    setMeasuredDimension(w, h)
    refresh.measure(exactly(w), exactly(h))
    headerHost.measure(exactly(w), exactly(top))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    refresh.layout(0, 0, r - l, b - t)
    headerHost.layout(0, 0, r - l, top)
    placeHeader()
  }

  override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
    super.onSizeChanged(w, h, ow, oh)
    post {
      emitScroll(true)
      emitVisible()
    }
  }


  private fun exactly(n: Int) = MeasureSpec.makeMeasureSpec(n, MeasureSpec.EXACTLY)

  private fun layoutNow() {
    if (width > 0 && height > 0) measureAndLayout()
  }

  // From JS

  fun propsChanged() {
    val pt = px(insetTop)
    val pb = px(insetBottom)
    if (recycler.paddingTop != pt || recycler.paddingBottom != pb) {
      val y = scrollY()
      recycler.setPadding(0, pt, 0, pb)
      val spinner = (40 * d).toInt()
      refresh.setProgressViewOffset(false, pt - spinner, pt + (24 * d).toInt())
      if (shown != null) {
        scrollToPx(y)
        layoutNow()
      }
    }
    refresh.isEnabled = refreshEnabled
    if (refresh.isRefreshing != refreshing && (!refreshing || refreshEnabled)) refresh.isRefreshing = refreshing
    val h = px(headerHeight)
    val m = shown
    if (h != top) {
      val y = scrollY()
      top = h
      if (m != null) show(m, y) else requestLayout()
    }
    val wanted = if (aspect) 0 else columns
    if (pinch == null && shown != null && shown?.key != wanted) models[wanted]?.let { switchKeepingTop(it) }
  }

  fun setItems(r: ItemsRecord) {
    pendingAnchor = shown?.let { a ->
      val y = scrollY()
      if (y <= 1 || a.itemCount == 0) return@let null
      val i = a.photoNear(0, y - top)
      ids.getOrNull(i)?.let { it to recycler.paddingTop + top + a.frame(i).top - y }
    }
    ids = r.ids
    labels = r.labels
    video = r.video
    titles = r.titles
    places = r.places
    val dir = r.thumbDir.removePrefix("file://").trimEnd('/')
    paths = if (dir.isEmpty()) emptyArray() else Array(ids.size) { GridMath.thumbPath(dir, ids[it]) }
    models.clear()
    if (shown != null) pendingScroll = scrollY()
    shown = null
    hiddenIndex = -1
    asked.clear()
    lastVisible = null
    rows.notifyDataSetChanged()
  }

  fun setLayout(r: LayoutRecord) {
    val m = GridModel(
      r.key, r.cell, r.kind, r.height, r.first.toIntArray(), r.count.toIntArray(), r.month.toIntArray(), r.widths, d,
    )
    if (m.itemCount != ids.size) return
    models[r.key] = m
    if (pinch != null) {
      pinch?.let { preload(m, it) }
      return
    }
    val wanted = if (aspect) 0 else columns
    if (r.key != wanted) return
    if (shown == null) {
      top = px(headerHeight)
      val anchored = pendingAnchor?.let { (id, at) ->
        val i = ids.indexOf(id)
        if (i < 0) null
        else GridMath.anchoredScroll(m, i, 0f, at.toFloat(), top, recycler.paddingTop, recycler.paddingBottom, height)
      }
      show(m, anchored ?: pendingScroll ?: 0)
      pendingScroll = null
      pendingAnchor = null
    } else if (shown?.key == r.key) {
      switchKeepingTop(m)
    }
  }

  fun thumbsReady(indices: List<Int>) {
    val ready = indices.toHashSet()
    asked.removeAll(ready)
    for (i in ready) pathOf(i)?.let { ThumbLoader.forget(it) }
    for (k in 0 until recycler.childCount) (recycler.getChildAt(k) as? RowView)?.reload(ready)
  }

  /** Scrolls to `y` points down the content (0 at the top, under the title). */
  fun scrollTo(y: Double, animated: Boolean) {
    if (shown == null) return
    if (animated) {
      recycler.smoothScrollBy(0, px(y) - scrollY())
    } else {
      scrollToPx(px(y))
      layoutNow()
      emitScroll(true)
    }
  }

  fun setHidden(index: Int) {
    hiddenIndex = index
    for (k in 0 until recycler.childCount) recycler.getChildAt(k).invalidate()
  }

  fun focus(index: Int) {
    for (k in 0 until recycler.childCount) {
      val row = recycler.getChildAt(k) as? RowView ?: continue
      if (row.contains(index)) return row.focusTile(index)
    }
  }

  // For the rows

  fun pathOf(i: Int): String? = paths.getOrNull(i)
  fun labelOf(i: Int): String = labels.getOrElse(i) { "" }
  fun isVideo(i: Int) = video.getOrElse(i) { false }

  fun tap(i: Int) {
    if (pinch == null && !swallowing) onTap(mapOf("index" to i))
  }

  // Scroll position: 0 is the header's top at the top padding, in pixels. Exact from the rows' known heights.

  /** Adapter position 0 is a spacer the header's height; row r is position r + 1. */
  private fun contentY(m: GridModel, p: Int) = if (p <= 0) 0 else top + m.rowTop[p - 1]

  private fun scrollY(): Int {
    val m = shown ?: return 0
    val c = lm.getChildAt(0) ?: return 0
    return contentY(m, lm.getPosition(c)) - (lm.getDecoratedTop(c) - recycler.paddingTop)
  }

  private fun maxScroll(m: GridModel) =
    GridMath.maxScroll(m, top, recycler.paddingTop, recycler.paddingBottom, height)

  private fun scrollToPx(y: Int) {
    val m = shown ?: return
    val yy = if (height > 0) GridMath.clampScroll(y, m, top, recycler.paddingTop, recycler.paddingBottom, height) else max(0, y)
    val p = if (yy < top || m.rows == 0) 0 else m.rowAt(yy - top) + 1
    lm.scrollToPositionWithOffset(p, contentY(m, p) - yy)
  }

  private fun placeHeader() {
    headerHost.translationY = (recycler.paddingTop - scrollY()).toFloat()
  }

  private fun show(m: GridModel, scroll: Int) {
    shown = m
    rows.notifyDataSetChanged()
    scrollToPx(scroll)
    layoutNow()
    placeHeader()
    emitScroll(true)
    emitVisible()
  }

  /** A new column count or new rows that are not a pinch (the View menu, a rotation): the photo at the top of
   *  the view stays where it is. */
  private fun switchKeepingTop(b: GridModel) {
    val a = shown ?: return show(b, 0)
    val y = scrollY()
    if (y <= 1 || a.itemCount == 0) return show(b, 0)
    val i = a.photoNear(0, y - top)
    val screenTop = recycler.paddingTop + top + a.frame(i).top - y
    show(b, GridMath.anchoredScroll(b, i, 0f, screenTop.toFloat(), top, recycler.paddingTop, recycler.paddingBottom, height))
  }

  // Events

  /** The offset JS sees, in points: 0 at rest at the top. */
  private fun emitScroll(force: Boolean) {
    val m = shown ?: return
    val now = SystemClock.uptimeMillis()
    if (!force && now - lastScrollEvent < 32) {
      if (!trailingScroll) {
        trailingScroll = true
        postDelayed({
          trailingScroll = false
          emitScroll(true)
        }, 40)
      }
      return
    }
    lastScrollEvent = now
    onGridScroll(mapOf("y" to scrollY() / d, "max" to maxScroll(m) / d, "viewport" to max(1, height) / d))
  }

  private fun emitVisible() {
    val m = shown ?: return
    if (height == 0) return
    val y = scrollY()
    // From just below a title laid over the grid, so the first photo is the one the title can name.
    val v = m.photos(y - top, y + height - recycler.paddingTop - top) ?: return
    if (v == lastVisible) return
    lastVisible = v
    onVisible(mapOf("first" to v.first, "last" to v.second))
  }

  // Thumbnails not on disk yet: JS fetches them (onThumbs need) and says when they land (thumbsReady)

  fun ask(i: Int) {
    if (!asked.add(i)) return
    drop.remove(i)
    need.add(i)
    queueThumbs()
  }

  /** A tile left the screen without its picture: JS may stop fetching it, and is asked again if it returns. */
  fun left(i: Int) {
    if (!asked.remove(i)) return
    if (!need.remove(i)) drop.add(i)
    queueThumbs()
  }

  private fun queueThumbs() {
    if (thumbsQueued) return
    thumbsQueued = true
    postDelayed({
      thumbsQueued = false
      if (need.isEmpty() && drop.isEmpty()) return@postDelayed
      onThumbs(mapOf("need" to need.toList(), "drop" to drop.toList()))
      need.clear()
      drop.clear()
    }, 100)
  }

  private fun stepFor(m: GridModel, i: Int): Int {
    val f = m.frame(i)
    return GridMath.step(max(f.width, f.height))
  }

  /** Decodes the next screen in the scroll's direction ahead of it, dropping what is no longer ahead. */
  private fun prefetch(down: Boolean) {
    val m = shown ?: return
    val y = scrollY() - top - recycler.paddingTop
    val range = (if (down) m.photos(y + height, y + 2 * height) else m.photos(y - height, y))
      ?.let { it.first..it.second } ?: IntRange.EMPTY
    val old = prefetchModel
    if (old != null) for (i in prefetched) if (i !in range || old !== m) pathOf(i)?.let { ThumbLoader.cancel(it, stepFor(old, i)) }
    for (i in range) pathOf(i)?.let { ThumbLoader.load(it, stepFor(m, i), ThumbLoader.PREFETCH) }
    prefetched = range
    prefetchModel = m
  }

  // Pinch

  private class Pinch(
    val start: Int, val anchor: Int, val u: Float, val ux: Float, var fx: Float, var fy: Float, val fromTop: Boolean,
  ) {
    /** The fingers' scale since the pinch began. */
    var total = 1f
    /** The scale at which the grid on screen is drawn at rest. */
    var base = 1f
    /** When the scale passed a step whose thumbnails were not decoded yet. */
    var crossedAt = 0L
    var stepped = false
    /** Each level's photos decoded around the anchor before it shows. */
    val preloads = HashMap<Int, Pair<GridModel, IntRange>>()
  }

  private var pinch: Pinch? = null
  /** Fingers that pinched are kept from the list until they all lift. */
  private var swallowing = false

  /** The two fingers' distance when the second landed, and when the pinch began. */
  private var downSpan = 0f
  private var beginSpan = 0f
  private val slop = android.view.ViewConfiguration.get(context).scaledTouchSlop

  private fun span(ev: MotionEvent) = kotlin.math.hypot(ev.getX(0) - ev.getX(1), ev.getY(0) - ev.getY(1))

  /** Two fingers moving apart or together, tracked directly: ScaleGestureDetector waits for the fingers to be
   *  about 27 mm apart, which swallows most of a pinch out that starts with them close. */
  private fun track(ev: MotionEvent) {
    when (ev.actionMasked) {
      MotionEvent.ACTION_POINTER_DOWN -> if (ev.pointerCount == 2) downSpan = span(ev)
      MotionEvent.ACTION_MOVE -> {
        if (ev.pointerCount < 2 || downSpan <= 0f) return
        val s = span(ev)
        val p = pinch
        if (p != null) {
          p.total = s / beginSpan
          // The photo follows the fingers if they drift together.
          p.fx = (ev.getX(0) + ev.getX(1)) / 2
          p.fy = (ev.getY(0) + ev.getY(1)) / 2
          change()
        } else if (!swallowing && kotlin.math.abs(s - downSpan) > slop &&
          begin((ev.getX(0) + ev.getX(1)) / 2, (ev.getY(0) + ev.getY(1)) / 2)
        ) {
          beginSpan = s
        }
      }
      MotionEvent.ACTION_POINTER_UP -> {
        downSpan = 0f
        end()
      }
      MotionEvent.ACTION_DOWN -> downSpan = 0f
    }
  }

  private val reduceMotion
    get() = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    if (pinchEnabled && shown != null) track(ev)
    if (!swallowing && pinch != null) {
      swallowing = true
      // The list and the rows let go of the fingers: no scroll, no tap.
      val cancel = MotionEvent.obtain(ev).apply { action = MotionEvent.ACTION_CANCEL }
      super.dispatchTouchEvent(cancel)
      cancel.recycle()
      parent?.requestDisallowInterceptTouchEvent(true)
    }
    if (!swallowing) return super.dispatchTouchEvent(ev)
    if (ev.actionMasked == MotionEvent.ACTION_UP || ev.actionMasked == MotionEvent.ACTION_CANCEL) {
      end()
      swallowing = false
    }
    return true
  }

  private fun begin(fx: Float, fy: Float): Boolean {
    val a = shown
    if (!pinchEnabled || a == null || a.itemCount == 0 || pinch != null) return false
    recycler.animate().cancel()
    setTransform(1f, 0f, 0f)
    recycler.stopScroll()
    val y = scrollY() + fy - recycler.paddingTop - top
    val i = a.photoNear(fx.toInt(), y.toInt())
    val f = a.frame(i)
    val u = if (f.height > 0) ((y - f.top) / f.height).coerceIn(0f, 1f) else 0.5f
    val ux = if (f.width > 0) ((fx - f.left) / f.width).coerceIn(0f, 1f) else 0.5f
    val p = Pinch(a.key, i, u, ux, fx, fy, scrollY() <= 1)
    pinch = p
    clipTo(p.fromTop)
    // Transforms are worked out about the view's corner.
    recycler.pivotX = 0f
    recycler.pivotY = 0f
    preloadAround(a, p)
    return true
  }

  /** Decodes both neighbouring levels around the anchor, as Immich warms the stops either side of the current one. */
  private fun preloadAround(a: GridModel, p: Pinch) {
    for (fewer in listOf(true, false)) {
      GridMath.neighbour(a.key, columns, ladder, fewer)?.let { k -> models[k]?.let { preload(it, p) } }
    }
  }

  /** About a screen and a half of `b` around where the anchor will sit, at the size `b` draws it. */
  private fun preload(b: GridModel, p: Pinch) {
    if (p.preloads[b.key]?.first === b) return
    val y = landing(b, p) - recycler.paddingTop - top
    val range = b.photos(y - height / 4, y + height + height / 4)?.let { it.first..it.second } ?: return
    p.preloads[b.key] = b to range
    for (i in range) pathOf(i)?.let { ThumbLoader.load(it, stepFor(b, i), ThumbLoader.PINCH) }
  }

  private fun preloaded(b: GridModel, p: Pinch): Boolean {
    val (m, range) = p.preloads[b.key] ?: return true
    for (i in range) {
      val path = pathOf(i) ?: continue
      if (!ThumbLoader.settled(path, stepFor(m, i))) return false
    }
    return true
  }

  /** Where level `b` is scrolled: the photo under the fingers stays under them, except that a pinch begun at the
   *  top stays at the top while that photo still shows whole there, so the first heading clears the title. */
  private fun landing(b: GridModel, p: Pinch): Int {
    val pt = recycler.paddingTop
    if (p.fromTop && pt + top + b.frame(p.anchor).bottom <= height - recycler.paddingBottom) return 0
    return GridMath.anchoredScroll(b, p.anchor, p.u, p.fy, top, pt, recycler.paddingBottom, height)
  }

  /** Fingers holding still past a step while its thumbnails decode: look again shortly. */
  private val recheck = Runnable { change() }

  private fun change() {
    val p = pinch ?: return
    val a = shown ?: return
    removeCallbacks(recheck)
    val s = p.total / p.base
    val fewer = s >= 1f
    val b = GridMath.neighbour(a.key, columns, ladder, fewer)?.let { models[it] }
    if (reduceMotion) {
      // No motion: one step at a firm squeeze, landing at once, anchored the same way.
      if (!p.stepped && b != null && (if (fewer) s > 1.3f else s < 1 / 1.3f)) {
        p.stepped = true
        step(p, b)
      }
      return
    }
    if (b == null) {
      // The end of the ladder: the grid gives a little, then stops.
      return transform(p, s.pow(0.15f))
    }
    val ratio = GridMath.ratio(a, b, p.anchor)
    if (GridMath.steps(s, ratio)) {
      val now = SystemClock.uptimeMillis()
      if (p.crossedAt == 0L) p.crossedAt = now
      // As Immich does, wait briefly for the next level's thumbnails so it does not land as placeholders.
      if (preloaded(b, p) || now - p.crossedAt > PRELOAD_WAIT_MS) {
        p.crossedAt = 0L
        p.base *= ratio
        step(p, b)
        preloadAround(b, p)
        // A long pinch carries on to the next step in the same gesture.
        return change()
      }
      postDelayed(recheck, 16)
    } else {
      p.crossedAt = 0L
    }
    transform(p, s)
  }

  private fun step(p: Pinch, b: GridModel) {
    show(b, landing(b, p))
    clipTo(scrollY() <= 1)
    performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
  }

  /**
   * Draws the grid on screen scaled by `scale` around the fingers, shifted so the anchor's point under the
   * fingers stays under them (after a step its column moved; letting go glides it home).
   */
  private fun transform(p: Pinch, scale: Float) {
    val m = shown ?: return
    val f = m.frame(p.anchor)
    val sy = scrollY()
    val pt = recycler.paddingTop
    val ax = f.left + p.ux * f.width
    val ay = pt + top + f.top + p.u * f.height - sy
    // The photo picked between the fingers stays under them, zooming in or out and through every step, so a
    // pinch on a bird ends on that bird. Only where that would show empty space past the grid's edges is it held
    // back. Letting go settles to the grid at rest.
    val w = width.toFloat()
    val tx = (p.fx - scale * ax).coerceIn(min(0f, w - scale * w), max(0f, w - scale * w))
    val above = pt - scale * (pt - sy)
    val below = height - recycler.paddingBottom - scale * (pt + top + m.total - sy)
    val want = p.fy - scale * ay
    val ty = if (below <= above) want.coerceIn(below, above) else want
    setTransform(scale, tx, ty)
  }

  private fun setTransform(scale: Float, tx: Float, ty: Float) {
    recycler.scaleX = scale
    recycler.scaleY = scale
    recycler.translationX = tx
    recycler.translationY = ty
    headerHost.alpha = if (scale == 1f && tx == 0f && ty == 0f) 1f else 0f
  }

  private fun end() {
    val p = pinch ?: return
    pinch = null
    removeCallbacks(recheck)
    for ((m, range) in p.preloads.values) for (i in range) pathOf(i)?.let { ThumbLoader.cancel(it, stepFor(m, i)) }
    if (reduceMotion) {
      setTransform(1f, 0f, 0f)
      clipTo(false)
    } else {
      recycler.animate().scaleX(1f).scaleY(1f).translationX(0f).translationY(0f)
        .setDuration(SETTLE_MS).setInterpolator(DecelerateInterpolator(1.5f))
        .withEndAction {
          headerHost.alpha = 1f
          clipTo(false)
        }
        .start()
    }
    emitScroll(true)
    emitVisible()
    val m = shown ?: return
    if (m.key != p.start) onColumns(mapOf("columns" to m.key))
  }

  /** While a pinch shows a level resting at the top, the scaled grid is kept below the title laid over it. */
  private var clipTop = false

  private fun clipTo(on: Boolean) {
    if (on == clipTop) return
    clipTop = on
    invalidate()
  }

  override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
    if (child !== refresh || !clipTop) return super.drawChild(canvas, child, drawingTime)
    val save = canvas.save()
    canvas.clipRect(0, recycler.paddingTop, width, height)
    val drawn = super.drawChild(canvas, child, drawingTime)
    canvas.restoreToCount(save)
    return drawn
  }

  // Rows

  private inner class Rows : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    override fun getItemCount() = shown?.let { it.rows + 1 } ?: 0

    override fun getItemViewType(p: Int) = when {
      p == 0 -> SPACER
      shown?.isHeading?.get(p - 1) == true -> HEADING
      else -> ROW
    }

    override fun onCreateViewHolder(parent: ViewGroup, type: Int): RecyclerView.ViewHolder {
      val v = when (type) {
        SPACER -> View(context)
        HEADING -> HeadingView(context)
        else -> RowView(this@PhotoGridView)
      }
      v.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0)
      return object : RecyclerView.ViewHolder(v) {}
    }

    override fun onBindViewHolder(h: RecyclerView.ViewHolder, p: Int) {
      val m = shown ?: return
      val v = h.itemView
      v.layoutParams.height = if (p == 0) top else m.rowHeight[p - 1]
      when (v) {
        is HeadingView -> {
          val month = m.month[p - 1]
          v.bind(titles.getOrElse(month) { "" }, places.getOrElse(month) { "" }, style)
        }
        is RowView -> v.bind(m, p - 1)
      }
    }

    override fun onViewRecycled(h: RecyclerView.ViewHolder) {
      (h.itemView as? RowView)?.unbind()
    }
  }

  companion object {
    private const val SPACER = 0
    private const val HEADING = 1
    private const val ROW = 2
    private const val SETTLE_MS = 300L
    /** Immich waits up to 250 ms for a level's first screen; a live pinch gets a little less. */
    private const val PRELOAD_WAIT_MS = 150L
  }
}
