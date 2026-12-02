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
