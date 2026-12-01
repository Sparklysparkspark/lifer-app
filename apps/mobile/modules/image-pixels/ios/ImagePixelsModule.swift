import Accelerate
import ExpoModulesCore
import ImageIO
import UniformTypeIdentifiers

private func fail(_ code: String, _ why: String) -> Exception {
  Exception(name: code, description: why)
}

// One opened photo; its upright sRGB pixels are decoded on first use and kept until release().
private final class Source {
  let uri: String
  let src: CGImageSource
  let width: Int  // upright
  let height: Int
  let isJpeg: Bool
  // Largest power of two that keeps the cached decode at or under 16.7 MP (67 MB of RGBA).
  let cacheFactor: Int
  private var cached: vImage_Buffer?

  init(_ uri: String) throws {
    let url = uri.hasPrefix("file:") ? URL(string: uri) : URL(fileURLWithPath: uri)
    guard let url = url,
          let src = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
          let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
          let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
          w > 0, h > 0 else {
      throw fail("DECODE", "Cannot read the image at \(uri)")
    }
    let o = props[kCGImagePropertyOrientation] as? Int ?? 1
    let swap = (5...8).contains(o)
    self.uri = uri
    self.src = src
    width = swap ? h : w
    height = swap ? w : h
    isJpeg = (CGImageSourceGetType(src) as String?) == UTType.jpeg.identifier
    var f = 1
    while (width / f) * (height / f) > 1 << 24 { f *= 2 }
    cacheFactor = f
  }

  deinit { cached?.free() }

  func pixels() throws -> vImage_Buffer {
    if let c = cached { return c }
    let c = try decode(factor: cacheFactor)
    cached = c
    return c
  }

  // Upright at 1/factor, RGBA unpremultiplied in sRGB. For JPEG ImageIO scales in the DCT, like
  // libvips shrink-on-load; the caller frees the buffer.
  func decode(factor: Int) throws -> vImage_Buffer {
    let opts: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: (max(width, height) + factor - 1) / factor,
    ]
    guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary),
          let format = vImage_CGImageFormat(
            bitsPerComponent: 8, bitsPerPixel: 32, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue), renderingIntent: .defaultIntent) else {
      throw fail("DECODE", "Cannot decode the image at \(uri)")
    }
    return try vImage_Buffer(cgImage: img, format: format)
  }
}

// Upright pixels of rect (whole image when nil) stretched to width x height, packed RGB.
private func render(
  _ s: Source, _ rect: (left: Double, top: Double, width: Double, height: Double)?, _ width: Int, _ height: Int
) throws -> Data {
  guard width > 0, height > 0, width * height <= 1 << 24 else {
    throw fail("BAD_SIZE", "Output size \(width)x\(height) is out of range")
  }
  let l = rect?.left ?? 0, t = rect?.top ?? 0
  let w = rect?.width ?? Double(s.width), h = rect?.height ?? Double(s.height)
  guard [l, t, w, h].allSatisfy({ $0 == $0.rounded() }), l >= 0, t >= 0, w >= 1, h >= 1,
        l + w <= Double(s.width), t + h <= Double(s.height) else {
    throw fail("BAD_RECT", "Rect is outside the \(s.width)x\(s.height) image")
  }

  // Whole JPEG: decode at sharp's fastShrinkOnLoad factor; an extract disables it in sharp too.
  var shrink = 1
  if rect == nil && s.isJpeg {
    let r = min(s.width / width, s.height / height)
    shrink = [8, 4, 2].first { r >= $0 } ?? 1
  }
  var own: vImage_Buffer?
  defer { own?.free() }
  let base: vImage_Buffer
  if shrink > s.cacheFactor {
    own = try s.decode(factor: shrink)
    base = own!
  } else {
    base = try s.pixels()
  }

  let sx = Double(base.width) / Double(s.width), sy = Double(base.height) / Double(s.height)
  let x0 = min(Int((l * sx).rounded()), Int(base.width) - 1)
  let y0 = min(Int((t * sy).rounded()), Int(base.height) - 1)
  let x1 = min(max(x0 + 1, Int(((l + w) * sx).rounded())), Int(base.width))
  let y1 = min(max(y0 + 1, Int(((t + h) * sy).rounded())), Int(base.height))
  // A view into the decode, no copy.
  var sub = vImage_Buffer(
    data: base.data + y0 * base.rowBytes + x0 * 4, height: vImagePixelCount(y1 - y0),
    width: vImagePixelCount(x1 - x0), rowBytes: base.rowBytes)
  var dst = try vImage_Buffer(width: width, height: height, bitsPerPixel: 32)
  defer { dst.free() }
  guard vImageScale_ARGB8888(&sub, &dst, nil, vImage_Flags(kvImageHighQualityResampling)) == kvImageNoError else {
    throw fail("RESIZE", "Resize failed")
  }
  var out = Data(count: width * height * 3)
  let err = out.withUnsafeMutableBytes { p -> vImage_Error in
    var rgb = vImage_Buffer(
      data: p.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 3)
    return vImageConvert_RGBA8888toRGB888(&dst, &rgb, vImage_Flags(kvImageNoFlags))
  }
  guard err == kvImageNoError else { throw fail("RESIZE", "Pixel conversion failed") }
  return out
}

// MARK: Expo bindings

struct PixelRect: Record {
  @Field var left: Double = 0
  @Field var top: Double = 0
  @Field var width: Double = 0
  @Field var height: Double = 0
}

public class ImagePixelsModule: Module {
  private let lock = NSLock()
  private var last: Source?

  private func source(_ uri: String) throws -> Source {
    if let s = last, s.uri == uri { return s }
    last = nil  // free the old decode before the new one
    let s = try Source(uri)
    last = s
    return s
  }

  public func definition() -> ModuleDefinition {
    Name("ImagePixels")

    AsyncFunction("size") { (uri: String) -> [String: Int] in
      self.lock.lock(); defer { self.lock.unlock() }
      let s = try self.source(uri)
      return ["width": s.width, "height": s.height]
    }

    AsyncFunction("read") { (uri: String, rect: PixelRect?, width: Int, height: Int) -> Data in
      self.lock.lock(); defer { self.lock.unlock() }
      let r = rect.map { (left: $0.left, top: $0.top, width: $0.width, height: $0.height) }
      return try render(self.source(uri), r, width, height)
    }

    Function("release") {
      self.lock.lock(); defer { self.lock.unlock() }
      self.last = nil
    }
  }
}
