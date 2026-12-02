import ImageIO
import UIKit

/// Decodes saved thumbnails off the main thread, downsampled to the size a cell draws them, and keeps them in
/// memory. Sizes come in steps so a pinch reuses a decode instead of making one per column count.
final class ThumbLoader {
  static let shared = ThumbLoader()

  /// Every decoded size of one thumbnail, under its path: one lookup per cell.
  private final class Sizes {
    var images: [Int: UIImage] = [:]
    var cost: Int { images.values.reduce(0) { $0 + Int($1.size.width * $1.size.height * 4) } }
  }
  private let cache = NSCache<NSString, Sizes>()
  private let queue: OperationQueue = {
    let q = OperationQueue()
    q.maxConcurrentOperationCount = 4
    q.qualityOfService = .userInitiated
    return q
  }()
  /// Main thread only: decodes on their way and who waits for them.
  private var waiting: [String: [(UIImage?) -> Void]] = [:]
  private var ops: [String: Operation] = [:]
  /// Files found missing, so a pinch does not wait on them; cleared when JS says they landed.
  private var missing = Set<NSString>()

  private init() {
    cache.totalCostLimit = 160 * 1024 * 1024
  }

  /// Short-side pixel steps a thumbnail is decoded at.
  static let steps: [Int] = [96, 192, 384, 768]

  static func step(forPoints side: CGFloat, scale: CGFloat) -> Int {
    let px = Int((side * scale).rounded(.up))
    return steps.first { $0 >= px } ?? steps[steps.count - 1]
  }

  private func key(_ path: NSString, _ step: Int) -> String { "\(step)|\(path)" }

  /// The sharpest copy in memory at least `step` big, else the biggest smaller one to show meanwhile.
  func cached(_ path: NSString, step: Int) -> (image: UIImage, sharp: Bool)? {
    guard let sizes = cache.object(forKey: path) else { return nil }
    var best: (Int, UIImage)?
    for (s, img) in sizes.images {
      if let b = best {
        let better = b.0 < step ? s > b.0 : (s >= step && s < b.0)
        if better { best = (s, img) }
      } else {
        best = (s, img)
      }
    }
    return best.map { ($0.1, $0.0 >= step) }
  }

  /// Decodes `path` at `step` and calls back on the main thread with the image, or nil when the file is missing.
  func load(_ path: NSString, step: Int, priority: Operation.QueuePriority = .normal, done: ((UIImage?) -> Void)? = nil) {
    let k = key(path, step)
    if let img = cache.object(forKey: path)?.images[step] {
      done?(img)
      return
    }
    if let done { waiting[k, default: []].append(done) }
    if let op = ops[k] {
      if priority.rawValue > op.queuePriority.rawValue { op.queuePriority = priority }
      return
    }
    let op = BlockOperation()
    op.queuePriority = priority
    op.addExecutionBlock { [weak self, weak op] in
      guard let self, op?.isCancelled == false else { return }
      let img = ThumbLoader.decode(path as String, shortSide: step)
      DispatchQueue.main.async {
        if let img {
          let sizes = self.cache.object(forKey: path) ?? Sizes()
          sizes.images[step] = img
          self.cache.setObject(sizes, forKey: path, cost: sizes.cost)
        } else {
          self.missing.insert(path)
        }
        self.ops[k] = nil
        let callbacks = self.waiting.removeValue(forKey: k) ?? []
        callbacks.forEach { $0(img) }
      }
    }
    ops[k] = op
    queue.addOperation(op)
  }

  /// Whether a pinch has nothing to wait for: some size in memory, or the file known missing.
  func settled(_ path: NSString, step: Int) -> Bool { missing.contains(path) || cached(path, step: step) != nil }

  func forget(_ path: NSString) { missing.remove(path) }

  /// Drops a queued prefetch nobody waits on.
  func cancel(_ path: NSString, step: Int) {
    let k = key(path, step)
    guard waiting[k] == nil, let op = ops[k] else { return }
    op.cancel()
    ops[k] = nil
  }

  static func decode(_ path: String, shortSide: Int) -> UIImage? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
      let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
      let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
      w > 0, h > 0
    else { return nil }
    // The image's short side reaches `shortSide`, so an aspect-filled cell of that size is sharp.
    let long = max(w, h)
    let maxPixel = min(long, Int((CGFloat(shortSide) * CGFloat(long) / CGFloat(min(w, h))).rounded(.up)))
    let opts: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixel,
    ]
    guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
    return UIImage(cgImage: cg)
  }
}
