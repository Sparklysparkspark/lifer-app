package app.lifer.photogrid

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import java.io.File
import java.util.concurrent.PriorityBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * Decodes saved thumbnails off the main thread, downsampled to the size a tile draws them, and keeps them in
 * memory. Sizes come in steps so a pinch reuses a decode instead of making one per column count. Every public
 * call is main thread only.
 */
object ThumbLoader {
  const val VISIBLE = 2
  const val PINCH = 1
  const val PREFETCH = 0

  private val cache = object : LruCache<String, Bitmap>(160 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
  }
  /** Paths found missing, so a pinch's preload does not wait on them; cleared when JS says they landed. */
  private val missing = HashSet<String>()
  private val main = Handler(Looper.getMainLooper())
  private val seq = AtomicLong()
  private val tasks = HashMap<String, Task>()

  private class Task(val path: String, val step: Int, var priority: Int) : Runnable, Comparable<Task> {
    val order = seq.incrementAndGet()
    val waiting = ArrayList<(Bitmap?) -> Unit>()
    @Volatile var cancelled = false

    // Higher priority first, then newest first: what just scrolled into view beats what scrolled past.
    override fun compareTo(other: Task) =
      if (priority != other.priority) other.priority - priority else other.order.compareTo(order)

    override fun run() {
      if (cancelled) return
      val img = decode(path, step)
      main.post { finish(this, img) }
    }
  }

  private val pool = ThreadPoolExecutor(3, 3, 30, TimeUnit.SECONDS, PriorityBlockingQueue<Runnable>())

  private fun key(path: String, step: Int) = "$step|$path"

  /** The sharpest copy in memory at least `step` big, else the biggest smaller one to show meanwhile. */
  fun cached(path: String, step: Int): Pair<Bitmap, Boolean>? {
    cache.get(key(path, step))?.let { return it to true }
    for (s in GridMath.steps) if (s > step) cache.get(key(path, s))?.let { return it to true }
    for (s in GridMath.steps.reversed()) if (s < step) cache.get(key(path, s))?.let { return it to false }
    return null
  }

  /** Whether `load` would add nothing: decoded at `step` or known missing. */
  fun settled(path: String, step: Int) = path in missing || cache.get(key(path, step)) != null

  fun forget(path: String) {
    missing.remove(path)
  }

  /** Decodes `path` at `step`; `done` gets the image on the main thread, or null when the file is missing. */
  fun load(path: String, step: Int, priority: Int, done: ((Bitmap?) -> Unit)? = null) {
    val k = key(path, step)
    cache.get(k)?.let {
      done?.invoke(it)
      return
    }
    tasks[k]?.let { t ->
      if (done != null) t.waiting.add(done)
      // Re-queue at the higher priority; the old entry runs as a no-op.
      if (priority > t.priority && pool.remove(t)) {
        t.priority = priority
        pool.execute(t)
      }
      return
    }
    val t = Task(path, step, priority)
    if (done != null) t.waiting.add(done)
    tasks[k] = t
    pool.execute(t)
  }

  /** Drops a queued decode nobody waits on (a prefetch that scrolled past). */
  fun cancel(path: String, step: Int) {
    val k = key(path, step)
    val t = tasks[k] ?: return
    if (t.waiting.isNotEmpty()) return
    tasks.remove(k)
    t.cancelled = true
    pool.remove(t)
  }

  /** One waiter leaves; the decode is dropped when it was the last. */
  fun release(path: String, step: Int, done: (Bitmap?) -> Unit) {
    tasks[key(path, step)]?.waiting?.remove(done) ?: return
    cancel(path, step)
  }

  private fun finish(t: Task, img: Bitmap?) {
    val k = key(t.path, t.step)
    if (tasks[k] === t) tasks.remove(k)
    if (img != null) cache.put(k, img) else missing.add(t.path)
    if (!t.cancelled) t.waiting.forEach { it(img) }
  }

  private fun decode(path: String, step: Int): Bitmap? = try {
    val f = File(path)
    if (!f.isFile) {
      null
    } else {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(path, bounds)
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
        null
      } else {
        val opts = BitmapFactory.Options().apply { inSampleSize = GridMath.sampleSize(bounds.outWidth, bounds.outHeight, step) }
        BitmapFactory.decodeFile(path, opts)?.also { it.prepareToDraw() }
      }
    }
  } catch (_: Throwable) {
    null
  }
}
