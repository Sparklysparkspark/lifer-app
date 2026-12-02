import UIKit

/// Colours and type sizes from the app's theme, so the native grid draws as the React one did.
struct GridStyle {
  var canvas: UIColor = .systemBackground
  var placeholder: UIColor = .secondarySystemBackground
  var ink: UIColor = .label
  var muted: UIColor = .secondaryLabel
  var titleSize: CGFloat = 20
  var placeSize: CGFloat = 15
  var padding: CGFloat = 20
}

/// One tile: the thumbnail is the content view's layer contents, so a cell is a single view (cheap to move on
/// every frame of a pinch). The play glyph is only made for videos.
final class PhotoCell: UICollectionViewCell {
  static let id = "photo"
  private var play: UIImageView?
  /// Which photo the cell shows, so a decode finishing after reuse is dropped.
  var photo = -1
  var image: UIImage? {
    didSet { if image !== oldValue { contentView.layer.contents = image?.cgImage } }
  }
  /// The line between tiles, drawn as a border in the page colour so the picture just fills the cell.
  var gap: CGFloat = 1 {
    didSet { if gap != oldValue { contentView.layer.borderWidth = gap } }
  }
  var edge: UIColor = .systemBackground {
    didSet { if edge != oldValue { contentView.layer.borderColor = edge.cgColor } }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    let l = contentView.layer
    l.contentsGravity = .resizeAspectFill
    l.masksToBounds = true
    l.borderWidth = gap
    l.borderColor = edge.cgColor
    isAccessibilityElement = true
    accessibilityTraits = [.image, .button]
  }

  required init?(coder: NSCoder) { nil }

  func show(video: Bool) {
    if video, play == nil {
      let v = UIImageView(
        image: UIImage(systemName: "play.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold)))
      v.tintColor = .white
      v.layer.shadowColor = UIColor.black.cgColor
      v.layer.shadowOpacity = 0.5
      v.layer.shadowRadius = 2
      v.layer.shadowOffset = .zero
      v.autoresizingMask = [.flexibleLeftMargin, .flexibleTopMargin]
      let s = v.bounds.size
      v.frame.origin = CGPoint(x: contentView.bounds.maxX - 6 - s.width, y: contentView.bounds.maxY - 6 - s.height)
      contentView.addSubview(v)
      play = v
    }
    play?.isHidden = !video
  }

  // Frames come from the layout; no self-sizing pass.
  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes)
    -> UICollectionViewLayoutAttributes
  {
    layoutAttributes
  }
}

/// A month heading: the month in bold and the place after it, bottom aligned like the React heading.
final class HeadingView: UICollectionReusableView {
  static let id = "heading"
  let label = UILabel()
  var inset: CGFloat = 20 { didSet { setNeedsLayout() } }

  override init(frame: CGRect) {
    super.init(frame: frame)
    label.numberOfLines = 0
    label.adjustsFontForContentSizeCategory = true
    addSubview(label)
    isAccessibilityElement = true
    accessibilityTraits = .header
  }

  required init?(coder: NSCoder) { nil }

  func set(title: String, place: String, style: GridStyle) {
    backgroundColor = style.canvas
    label.attributedText = HeadingView.text(title: title, place: place, style: style)
    accessibilityLabel = place.isEmpty ? title : "\(title), \(place)"
  }

  static func text(title: String, place: String, style: GridStyle) -> NSAttributedString {
    let metrics = UIFontMetrics(forTextStyle: .title3)
    let s = NSMutableAttributedString(
      string: title,
      attributes: [
        .font: metrics.scaledFont(for: .systemFont(ofSize: style.titleSize, weight: .bold)),
        .foregroundColor: style.ink,
      ])
    if !place.isEmpty {
      s.append(
        NSAttributedString(
          string: "  \(place)",
          attributes: [
            .font: UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: style.placeSize)),
            .foregroundColor: style.muted,
          ]))
    }
    return s
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let w = bounds.width - inset * 2
    let fit = label.sizeThatFits(CGSize(width: w, height: bounds.height - 6))
    let h = min(fit.height, bounds.height - 6)
    label.frame = CGRect(x: inset, y: bounds.height - 6 - h, width: w, height: h)
  }

  override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes)
    -> UICollectionViewLayoutAttributes
  {
    layoutAttributes
  }
}
