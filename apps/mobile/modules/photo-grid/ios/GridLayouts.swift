import UIKit

let headingKind = "heading"

/// Heading attributes carry whether they are fading (a grid without headings on the other side of a pinch).
private func headingAttributes(_ m: Int, _ frame: CGRect, alpha: CGFloat = 1) -> UICollectionViewLayoutAttributes {
  let a = UICollectionViewLayoutAttributes(forSupplementaryViewOfKind: headingKind, with: IndexPath(item: m, section: 0))
  a.frame = frame
  a.alpha = alpha
  return a
}

private func itemAttributes(_ i: Int, _ frame: CGRect) -> UICollectionViewLayoutAttributes {
  let a = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: i, section: 0))
  a.frame = frame
  return a
}

/// One grid at rest. Rows start `top` points down the content, under the header.
final class GridLayout: UICollectionViewLayout {
  let model: GridModel
  let top: CGFloat
  /// The offset UIKit should land on when this layout is swapped in.
  var landing: CGFloat?

  init(model: GridModel, top: CGFloat) {
    self.model = model
    self.top = top
    super.init()
  }

  required init?(coder: NSCoder) { nil }

  override var collectionViewContentSize: CGSize { CGSize(width: model.width, height: top + model.total) }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    guard let rows = model.rows(from: rect.minY - top, to: rect.maxY - top) else { return [] }
    var out = [UICollectionViewLayoutAttributes]()
    out.reserveCapacity(rows.count * 8)
    for r in rows {
      if model.isHeading[r] {
        if let f = model.headingFrame(month: model.month[r]) {
          out.append(headingAttributes(model.month[r], f.offsetBy(dx: 0, dy: top)))
        }
        continue
      }
      for i in model.first[r]..<(model.first[r] + model.count[r]) {
        out.append(itemAttributes(i, model.frame(of: i).offsetBy(dx: 0, dy: top)))
      }
    }
    return out
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard indexPath.item < model.itemCount else { return nil }
    return itemAttributes(indexPath.item, model.frame(of: indexPath.item).offsetBy(dx: 0, dy: top))
  }

  override func layoutAttributesForSupplementaryView(ofKind elementKind: String, at indexPath: IndexPath)
    -> UICollectionViewLayoutAttributes?
  {
    guard let f = model.headingFrame(month: indexPath.item) else { return nil }
    return headingAttributes(indexPath.item, f.offsetBy(dx: 0, dy: top))
  }

  override func targetContentOffset(forProposedContentOffset proposed: CGPoint) -> CGPoint {
    guard let y = landing else { return proposed }
    return CGPoint(x: 0, y: y)
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    newBounds.width != collectionView?.bounds.width
  }
}

/// A pinch between two grids: every photo is drawn part way from where grid `a` (scrolled to `oa`) draws it on
/// screen to where grid `b` (scrolled to `ob`) will, while the collection view itself stays put at `base`.
/// At progress 1 the screen matches `b` at rest exactly, so swapping in `b` shows no jump.
final class BlendLayout: UICollectionViewLayout {
  var a: GridModel
  var oa: CGFloat
  var b: GridModel?
  var ob: CGFloat = 0
  var progress: CGFloat = 0
  /// Where the fingers met, in the content: tiles nearer it draw over those passing by.
  var focus = CGPoint.zero
  let top: CGFloat
  let base: CGFloat
  let size: CGSize

  init(a: GridModel, oa: CGFloat, top: CGFloat, base: CGFloat, size: CGSize) {
    self.a = a
    self.oa = oa
    self.top = top
    self.base = base
    self.size = size
    super.init()
  }

  required init?(coder: NSCoder) { nil }

  override var collectionViewContentSize: CGSize { size }

  /// Photo `i` in content coordinates for the current progress.
  private func frame(_ i: Int) -> CGRect {
    let fa = a.frame(of: i).offsetBy(dx: 0, dy: top - oa + base)
    guard let b else { return fa }
    let fb = b.frame(of: i).offsetBy(dx: 0, dy: top - ob + base)
    return GridMath.lerp(fa, fb, progress)
  }

  private func heading(_ m: Int) -> UICollectionViewLayoutAttributes? {
    let fa = a.headingFrame(month: m)?.offsetBy(dx: 0, dy: top - oa + base)
    let fb = b?.headingFrame(month: m)?.offsetBy(dx: 0, dy: top - ob + base)
    switch (fa, fb) {
    case let (x?, y?): return under(headingAttributes(m, GridMath.lerp(x, y, progress)))
    case let (x?, nil): return under(headingAttributes(m, x, alpha: b == nil ? 1 : max(0, 1 - progress)))
    case let (nil, y?): return under(headingAttributes(m, y, alpha: min(1, progress)))
    default: return nil
    }
  }

  /// Headings pass under the tiles while a pinch reflows them.
  private func under(_ x: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    x.zIndex = -4
    return x
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    // The screen window in each grid's own content, then every photo or heading either grid shows there.
    let s0 = rect.minY - base
    let s1 = rect.maxY - base
    var items = IndexSet()
    var months = Set<Int>()
    func collect(_ m: GridModel, _ o: CGFloat) {
      guard let rows = m.rows(from: s0 + o - top, to: s1 + o - top) else { return }
      for r in rows {
        if m.isHeading[r] { months.insert(m.month[r]) } else if m.count[r] > 0 {
          items.insert(integersIn: m.first[r]..<(m.first[r] + m.count[r]))
        }
      }
    }
    collect(a, oa)
    if let b { collect(b, ob) }
    var out = [UICollectionViewLayoutAttributes]()
    out.reserveCapacity(items.count + months.count)
    for i in items where i < a.itemCount { out.append(nearFirst(itemAttributes(i, frame(i)))) }
    for m in months { if let h = heading(m) { out.append(h) } }
    return out
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard indexPath.item < a.itemCount else { return nil }
    return nearFirst(itemAttributes(indexPath.item, frame(indexPath.item)))
  }

  // A few coarse levels only: every distinct zIndex makes UIKit order subviews one by one.
  private func nearFirst(_ x: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
    x.zIndex = -min(3, Int(hypot(x.center.x - focus.x, x.center.y - focus.y) / 160))
    return x
  }

  override func layoutAttributesForSupplementaryView(ofKind elementKind: String, at indexPath: IndexPath)
    -> UICollectionViewLayoutAttributes?
  {
    heading(indexPath.item)
  }

  override func targetContentOffset(forProposedContentOffset proposed: CGPoint) -> CGPoint {
    CGPoint(x: 0, y: base)
  }
}
