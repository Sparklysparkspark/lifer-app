package app.lifer.imagepixels

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Canvas
import android.graphics.ColorSpace
import android.graphics.Rect
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

class PixelRect : Record {
  @Field var left: Double = 0.0
  @Field var top: Double = 0.0
  @Field var width: Double = 0.0
  @Field var height: Double = 0.0
}

// One opened photo; the region decoder holds the compressed file, pixels are decoded per call.
private class Source(val uri: String) {
  val path: String = if (uri.startsWith("file:")) Uri.parse(uri).path ?: uri else uri
  val orientation: Int
  val rawW: Int
  val rawH: Int
  val isJpeg: Boolean
  val decoder: BitmapRegionDecoder? by lazy {
    try {
      if (Build.VERSION.SDK_INT >= 31) BitmapRegionDecoder.newInstance(path)
      else @Suppress("DEPRECATION") BitmapRegionDecoder.newInstance(path, false)
    } catch (e: Exception) {
      null
    }
  }

  init {
    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(path, o)
    if (o.outWidth <= 0 || o.outHeight <= 0) throw CodedException("DECODE", "Cannot read the image at $uri", null)
    rawW = o.outWidth
    rawH = o.outHeight
    isJpeg = o.outMimeType == "image/jpeg"
    val exif = try {
      ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)
    } catch (e: Exception) {
      1
    }
    orientation = if (exif in 1..8) exif else 1
  }

  val swap get() = orientation in 5..8

  fun close() = decoder?.recycle()
}

// Upright point to raw point for EXIF orientation o; edge = 0 for pixel edges, 1 for pixel indices.
private fun toRaw(o: Int, x: Int, y: Int, w: Int, h: Int, edge: Int): Pair<Int, Int> = when (o) {
  2 -> Pair(w - edge - x, y)
  3 -> Pair(w - edge - x, h - edge - y)
  4 -> Pair(x, h - edge - y)
  5 -> Pair(y, x)
  6 -> Pair(y, h - edge - x)
  7 -> Pair(w - edge - y, h - edge - x)
  8 -> Pair(w - edge - y, x)
  else -> Pair(x, y)
}

private fun lanczos3(x: Double): Double {
  if (x == 0.0) return 1.0
  if (abs(x) >= 3.0) return 0.0
  val px = PI * x
  return 3.0 * sin(px) * sin(px / 3.0) / (px * px)
}

// Lanczos3 taps per output index, kernel widened when shrinking (antialiased, like libvips reduce).
private class Taps(src: Int, dst: Int) {
  val n: Int
  val idx: IntArray
  val w: FloatArray

  init {
    val scale = src.toDouble() / dst
    val fs = max(1.0, scale)
    val support = 3.0 * fs
    n = 2 * ceil(support).toInt() + 1
    idx = IntArray(dst * n)
    w = FloatArray(dst * n)
    for (i in 0 until dst) {
      val c = (i + 0.5) * scale - 0.5
      val first = ceil(c - support).toInt()
      var sum = 0.0
      for (k in 0 until n) sum += lanczos3((first + k - c) / fs)
      for (k in 0 until n) {
        idx[i * n + k] = (first + k).coerceIn(0, src - 1)
        w[i * n + k] = (lanczos3((first + k - c) / fs) / sum).toFloat()
      }
    }
  }
}

// Stretch-resizes ARGB pixels to packed RGB with separable Lanczos3.
private fun resize(px: IntArray, sw: Int, sh: Int, dw: Int, dh: Int): ByteArray {
  val tx = Taps(sw, dw)
  val ty = Taps(sh, dh)
  val tmp = FloatArray(sh * dw * 3)
  for (y in 0 until sh) {
    val row = y * sw
    for (x in 0 until dw) {
      var r = 0f; var g = 0f; var b = 0f
      for (k in 0 until tx.n) {
        val p = px[row + tx.idx[x * tx.n + k]]
        val wt = tx.w[x * tx.n + k]
        r += ((p shr 16) and 0xff) * wt
        g += ((p shr 8) and 0xff) * wt
        b += (p and 0xff) * wt
      }
      val o = (y * dw + x) * 3
      tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b
    }
  }
  val out = ByteArray(dw * dh * 3)
  for (y in 0 until dh) {
    for (x in 0 until dw) {
      var r = 0f; var g = 0f; var b = 0f
      for (k in 0 until ty.n) {
        val o = (ty.idx[y * ty.n + k] * dw + x) * 3
        val wt = ty.w[y * ty.n + k]
        r += tmp[o] * wt; g += tmp[o + 1] * wt; b += tmp[o + 2] * wt
      }
      val o = (y * dw + x) * 3
      out[o] = r.roundToInt().coerceIn(0, 255).toByte()
      out[o + 1] = g.roundToInt().coerceIn(0, 255).toByte()
      out[o + 2] = b.roundToInt().coerceIn(0, 255).toByte()
    }
  }
  return out
}

class ImagePixelsModule : Module() {
  private val lock = Any()
  private var last: Source? = null

  private fun source(uri: String): Source {
    last?.let { if (it.uri == uri) return it }
    last?.close()
    last = null
    return Source(uri).also { last = it }
  }

  private fun render(s: Source, rect: PixelRect?, width: Int, height: Int): ByteArray {
    if (width <= 0 || height <= 0 || width.toLong() * height > (1 shl 24)) {
      throw CodedException("BAD_SIZE", "Output size ${width}x$height is out of range", null)
    }
    val upW = if (s.swap) s.rawH else s.rawW
    val upH = if (s.swap) s.rawW else s.rawH
    val l = rect?.left ?: 0.0
    val t = rect?.top ?: 0.0
    val w = rect?.width ?: upW.toDouble()
    val h = rect?.height ?: upH.toDouble()
    if (listOf(l, t, w, h).any { it != Math.rint(it) } || l < 0 || t < 0 || w < 1 || h < 1 || l + w > upW || t + h > upH) {
      throw CodedException("BAD_RECT", "Rect is outside the ${upW}x$upH image", null)
    }
    val a = toRaw(s.orientation, l.toInt(), t.toInt(), s.rawW, s.rawH, 0)
    val b = toRaw(s.orientation, (l + w).toInt(), (t + h).toInt(), s.rawW, s.rawH, 0)
    val raw = Rect(min(a.first, b.first), min(a.second, b.second), max(a.first, b.first), max(a.second, b.second))
    // Target in raw orientation; the small result is oriented at the end.
    val tw = if (s.swap) height else width
    val th = if (s.swap) width else height

    var sample = 1
    if (rect == null && s.isJpeg) {
      // sharp's fastShrinkOnLoad for a whole JPEG (libjpeg DCT scaling, as inSampleSize does).
      val r = min(s.rawW / tw, s.rawH / th)
      sample = listOf(8, 4, 2).firstOrNull { r >= it } ?: 1
    } else {
      // Keep the decode at least 2x the target so the Lanczos step does the real reduction.
      while (raw.width() / (sample * 2) >= 2 * tw && raw.height() / (sample * 2) >= 2 * th) sample *= 2
    }
    while ((raw.width() / sample).toLong() * (raw.height() / sample) > (1 shl 24)) sample *= 2

    val opts = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
      if (Build.VERSION.SDK_INT >= 26) inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
    }
    var bmp = s.decoder?.decodeRegion(raw, opts) ?: run {
      // No region decoder for this format: decode whole at the sample size and crop.
      val full = BitmapFactory.decodeFile(s.path, opts) ?: throw CodedException("DECODE", "Cannot decode ${s.uri}", null)
      val x = (raw.left / sample).coerceIn(0, full.width - 1)
      val y = (raw.top / sample).coerceIn(0, full.height - 1)
      val crop = Bitmap.createBitmap(
        full, x, y,
        (raw.width() / sample).coerceIn(1, full.width - x), (raw.height() / sample).coerceIn(1, full.height - y),
      )
      if (crop !== full) full.recycle()
      crop
    }
    if (Build.VERSION.SDK_INT >= 26 && bmp.colorSpace != null && bmp.colorSpace != ColorSpace.get(ColorSpace.Named.SRGB)) {
      // Canvas converts colour spaces when drawing; the region decoder may keep the embedded one.
      val srgb = Bitmap.createBitmap(bmp.width, bmp.height, Bitmap.Config.ARGB_8888, bmp.hasAlpha(), ColorSpace.get(ColorSpace.Named.SRGB))
      Canvas(srgb).drawBitmap(bmp, 0f, 0f, null)
      bmp.recycle()
      bmp = srgb
    }
    val bw = bmp.width
    val bh = bmp.height
    val px = IntArray(bw * bh)
    bmp.getPixels(px, 0, bw, 0, 0, bw, bh)
    bmp.recycle()

    val small = resize(px, bw, bh, tw, th)
    if (s.orientation == 1) return small
    val out = ByteArray(width * height * 3)
    for (y in 0 until height) {
      for (x in 0 until width) {
        val (rx, ry) = toRaw(s.orientation, x, y, tw, th, 1)
        val src = (ry * tw + rx) * 3
        val dst = (y * width + x) * 3
        out[dst] = small[src]; out[dst + 1] = small[src + 1]; out[dst + 2] = small[src + 2]
      }
    }
    return out
  }

  override fun definition() = ModuleDefinition {
    Name("ImagePixels")

    AsyncFunction("size") { uri: String ->
      synchronized(lock) {
        val s = source(uri)
        if (s.swap) mapOf("width" to s.rawH, "height" to s.rawW) else mapOf("width" to s.rawW, "height" to s.rawH)
      }
    }

    AsyncFunction("read") { uri: String, rect: PixelRect?, width: Int, height: Int ->
      synchronized(lock) { render(source(uri), rect, width, height) }
    }

    Function("release") {
      synchronized(lock) {
        last?.close()
        last = null
      }
    }
  }
}
