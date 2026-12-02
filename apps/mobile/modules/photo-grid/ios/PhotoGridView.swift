import ExpoModulesCore
import UIKit

/// The photo grid as a UICollectionView, as Photos draws it: JS sends the photos and each column count's rows
/// (README.md), this view scrolls, draws thumbnails from disk and pinches between column counts under the fingers.
final class PhotoGridView: ExpoView, UICollectionViewDataSource, UICollectionViewDelegate,
  UICollectionViewDataSourcePrefetching
{
  let onTap = EventDispatcher()
  let onVisible = EventDispatcher()
  let onGridScroll = EventDispatcher()
  let onColumns = EventDispatcher()
  let onThumbs = EventDispatcher()
  let onRefresh = EventDispatcher()

  // Props
  var columns = 3
  var aspect = false
  var ladder = [1, 2, 3, 5, 7, 9, 12, 16]
  var denseFrom = 12
  /// Room above the content under a title laid over the grid; the offsets JS sees start below it.
  var insetTop: CGFloat = 0
  var insetBottom: CGFloat = 0
  /// Also clear the bars around the screen (a navigation bar, the tab bar), as a React list's automatic inset does.
  var automaticInsets = false
  var headerHeight: CGFloat = 0
  var pinchEnabled = false
  var refreshEnabled = false
  var refreshing = false
  var style = GridStyle()

  // Data from JS
  private var ids: [String] = []
  private var labels: [String] = []
  private var video: [Bool] = []
  private var titles: [String] = []
  private var places: [String] = []
  private var thumbDir = ""
  /// Each photo's thumbnail file, made once per photo list.
  private var paths: [NSString] = []
  private var models: [Int: GridModel] = [:]
  /// The grid on screen; nil until its rows arrive.
  private var shown: GridModel?
  private var top: CGFloat = 0
  /// Where to scroll once a grid arrives after the photos changed.
  private var pendingOffset: CGFloat?
  /// The photo at the top of the view when the photos changed and where it was drawn: a sync that adds photos
  /// above leaves it there.
  private var pendingAnchor: (id: String, screenTop: CGFloat)?
  private var hiddenIndex = -1

  private let collection: UICollectionView
  private let headerHost = UIView()
  private var refresh: UIRefreshControl?

  private var lastScrollEvent: CFTimeInterval = 0
  private var trailingScroll = false
  private var lastVisible = (-1, -1)
  private var asked = Set<Int>()
  private var need = Set<Int>()
  private var drop = Set<Int>()
  private var thumbsQueued = false

  required init(appContext: AppContext? = nil) {
    collection = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
    super.init(appContext: appContext)
    collection.dataSource = self
    collection.delegate = self
    collection.prefetchDataSource = self
    collection.register(PhotoCell.self, forCellWithReuseIdentifier: PhotoCell.id)
    collection.register(HeadingView.self, forSupplementaryViewOfKind: headingKind, withReuseIdentifier: HeadingView.id)
    collection.contentInsetAdjustmentBehavior = .never
    collection.alwaysBounceVertical = true
    // The scrubber's handle stands in for the scroll indicator.
    collection.showsVerticalScrollIndicator = false
    collection.backgroundColor = .clear
    collection.keyboardDismissMode = .onDrag
    // A grid scaled up by a pinch stays inside its own bounds, under the bars around it.
    clipsToBounds = true
    addSubview(collection)
    collection.addSubview(headerHost)
    let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))
    collection.addGestureRecognizer(pinch)
  }

  // The React header (the list header of the old grid) lives in the scrolling content, above the first row.
  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    headerHost.insertSubview(childComponentView, at: index)
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    childComponentView.removeFromSuperview()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // Size and centre, not frame: a pinch scales the grid with a transform, under which frame is undefined.
    if collection.bounds.size != bounds.size { collection.bounds.size = bounds.size }
    collection.center = CGPoint(x: bounds.midX, y: bounds.midY)
    headerHost.frame = CGRect(x: 0, y: 0, width: bounds.width, height: headerHeight)
  }

  // MARK: - From JS

  func propsChanged() {
    let inset = UIEdgeInsets(top: insetTop, left: 0, bottom: insetBottom, right: 0)
    let behaviour: UIScrollView.ContentInsetAdjustmentBehavior = automaticInsets ? .automatic : .never
    if collection.contentInset != inset || collection.contentInsetAdjustmentBehavior != behaviour {
      let atTop = collection.contentOffset.y <= -inTop + 1
      collection.contentInsetAdjustmentBehavior = behaviour
      collection.contentInset = inset
      if atTop { collection.contentOffset.y = -inTop }
    }
    if let refresh, !refreshing, refresh.isRefreshing { refresh.endRefreshing() }
    if refreshEnabled && refresh == nil {
      let r = UIRefreshControl()
      r.addTarget(self, action: #selector(pulled), for: .valueChanged)
      collection.refreshControl = r
      refresh = r
    } else if !refreshEnabled, refresh != nil {
      collection.refreshControl = nil
      refresh = nil
    }
    let wanted = aspect ? 0 : columns
    if let m = shown, headerHeight != top {
      top = headerHeight
      headerHost.frame.size.height = headerHeight
      show(m, offset: collection.contentOffset.y)
    }
    if pinch == nil, settling == nil, shown?.key != wanted, let m = models[wanted] { switchKeepingTop(to: m) }
    for case let h as HeadingView in collection.visibleSupplementaryViews(ofKind: headingKind) { h.inset = style.padding }
  }

  func setItems(_ r: ItemsRecord) {
    pendingAnchor = nil
    if let a = shown, a.itemCount > 0, collection.contentOffset.y > -inTop + 1 {
      let c = collection.contentOffset.y
      let i = a.photo(near: 0, c + inTop - top)
      if i >= 0, i < ids.count { pendingAnchor = (ids[i], top + a.frame(of: i).minY - c) }
    }
    ids = r.ids
    labels = r.labels
    video = r.video
    titles = r.titles
    places = r.places
    thumbDir = r.thumbDir.hasPrefix("file://")
      ? (URL(string: r.thumbDir)?.path ?? r.thumbDir) : r.thumbDir
    paths = thumbDir.isEmpty
      ? [] : ids.map { "\(thumbDir)/\($0.replacingOccurrences(of: "~", with: "_")).img" as NSString }
    models = [:]
    underModel = nil
    under?.reloadData()
    if shown != nil { pendingOffset = collection.contentOffset.y }
    shown = nil
    hiddenIndex = -1
    asked = []
    collection.reloadData()
  }

  func setLayout(_ r: LayoutRecord) {
    let m = GridModel(
      key: r.key, width: CGFloat(r.width), cell: CGFloat(r.cell), kind: r.kind, height: r.height, first: r.first,
      count: r.count, month: r.month, widths: r.widths)
    guard m.itemCount == ids.count else { return }
    models[r.key] = m
    guard pinch == nil, settling == nil else { return }
    let wanted = aspect ? 0 : columns
    if r.key != wanted { return }
    if shown == nil {
      top = headerHeight
      if let a = pendingAnchor, let i = ids.firstIndex(of: a.id) {
        show(
          m,
          offset: GridMath.anchoredOffset(
            m, item: i, u: 0, focusY: a.screenTop, top: top, insetTop: inTop, insetBottom: inBottom,
            viewHeight: viewHeight))
      } else {
        show(m, offset: clamp(pendingOffset ?? -inTop, m))
      }
      pendingOffset = nil
      pendingAnchor = nil
    } else if shown?.key == r.key {
      switchKeepingTop(to: m)
    }
  }

  func thumbsReady(_ indices: [Int]) {
    let ready = Set(indices)
    asked.subtract(ready)
    var paths = [IndexPath]()
    for ip in collection.indexPathsForVisibleItems where ready.contains(ip.item) { paths.append(ip) }
    if !paths.isEmpty { collection.reconfigureItems(at: paths) }
  }

  /// Scrolls to `y` points down the content (0 at the top, under the title).
  func scroll(to y: CGFloat, animated: Bool) {
    guard let m = shown else { return }
    collection.setContentOffset(CGPoint(x: 0, y: clamp(y - insetTop, m)), animated: animated)
    if !animated { emitScroll(force: true) }
  }

  func setHidden(_ index: Int) {
    let was = hiddenIndex
    hiddenIndex = index
    for case let cell as PhotoCell in collection.visibleCells where cell.photo == was || cell.photo == index {
      cell.contentView.alpha = cell.photo == hiddenIndex ? 0 : 1
    }
  }

  func focus(_ index: Int) {
    guard let cell = collection.cellForItem(at: IndexPath(item: index, section: 0)) else { return }
    UIAccessibility.post(notification: .layoutChanged, argument: cell)
  }

  // MARK: - Showing a grid

  private var viewHeight: CGFloat { max(1, bounds.height) }
  /// The insets the content really has, with any bars an automatic inset clears.
  private var inTop: CGFloat { collection.adjustedContentInset.top }
  private var inBottom: CGFloat { collection.adjustedContentInset.bottom }

  private func clamp(_ o: CGFloat, _ m: GridModel) -> CGFloat {
    let maxOffset = max(-inTop, top + m.total + inBottom - viewHeight)
    return min(max(o, -inTop), maxOffset)
  }

  private func show(_ m: GridModel, offset: CGFloat) {
    let wasEmpty = shown == nil
    shown = m
    let l = GridLayout(model: m, top: top)
    l.landing = clamp(offset, m)
    if wasEmpty {
      collection.reloadData()
    }
    collection.setCollectionViewLayout(l, animated: false)
    collection.layoutIfNeeded()
    collection.contentOffset = CGPoint(x: 0, y: clamp(offset, m))
    l.landing = nil
    let visible = collection.indexPathsForVisibleItems
    if !wasEmpty, !visible.isEmpty { collection.reconfigureItems(at: visible) }
    emitScroll(force: true)
    emitVisible()
  }

  /// A new column count or new rows that are not a pinch (the View menu, a rotation): the photo at the top of
  /// the view stays where it is.
  private func switchKeepingTop(to b: GridModel) {
    guard let a = shown else { return show(b, offset: -inTop) }
    let c = collection.contentOffset.y
    if c <= -inTop + 1 || a.itemCount == 0 { return show(b, offset: -inTop) }
    let line = c + inTop
    let i = a.photo(near: 0, line - top)
    let screenTop = top + a.frame(of: i).minY - c
    show(
      b,
      offset: GridMath.anchoredOffset(
        b, item: i, u: 0, focusY: screenTop, top: top, insetTop: inTop, insetBottom: inBottom,
        viewHeight: viewHeight))
  }

  // MARK: - Data source

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    guard let m = model(of: collectionView) else { return 0 }
    return min(m.itemCount, ids.count)
  }

  /// The grid a collection view draws: the one on screen, or the one shown behind a shrinking pinch.
  private func model(of v: UICollectionView) -> GridModel? { v === under ? underModel : shown }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: PhotoCell.id, for: indexPath) as! PhotoCell
    let i = indexPath.item
    let m = model(of: collectionView)
    let dense = (m?.key ?? 0) >= denseFrom
    cell.gap = dense ? 0.5 : 1
    cell.edge = style.canvas
    cell.contentView.backgroundColor = style.placeholder
    cell.show(video: !dense && i < video.count && video[i])
    cell.accessibilityLabel = i < labels.count ? labels[i] : nil
    cell.contentView.alpha = i == hiddenIndex ? 0 : 1
    if cell.photo != i { cell.image = nil }
    cell.photo = i
    loadImage(cell, i, m)
    return cell
  }

  func collectionView(
    _ collectionView: UICollectionView, viewForSupplementaryElementOfKind kind: String, at indexPath: IndexPath
  ) -> UICollectionReusableView {
    let v =
      collectionView.dequeueReusableSupplementaryView(
        ofKind: kind, withReuseIdentifier: HeadingView.id, for: indexPath) as! HeadingView
    let m = indexPath.item
    v.inset = style.padding
    v.set(title: m < titles.count ? titles[m] : "", place: m < places.count ? places[m] : "", style: style)
    return v
  }

  private func path(_ i: Int) -> NSString? { i < paths.count ? paths[i] : nil }

  private func step(_ i: Int, _ m: GridModel? = nil) -> Int {
    let f = (m ?? shown)?.frame(of: i).size ?? CGSize(width: 100, height: 100)
    return ThumbLoader.step(forPoints: max(f.width, f.height), scale: window?.screen.scale ?? 3)
  }

  private func loadImage(_ cell: PhotoCell, _ i: Int, _ m: GridModel?) {
    guard let p = path(i) else { return }
    let s = step(i, m)
    if let got = ThumbLoader.shared.cached(p, step: s) {
      cell.image = got.image
      if got.sharp { return }
    }
    let id = ids[i]
    ThumbLoader.shared.load(p, step: s, priority: .veryHigh) { [weak self, weak cell] img in
      guard let self, let cell, cell.photo == i, i < self.ids.count, self.ids[i] == id else { return }
      if let img { cell.image = img } else if cell.image == nil { self.ask(i) }
    }
  }

  // MARK: - Thumbnails not on disk yet: JS fetches them (onThumbs need) and says when they land (thumbsReady)

  private func ask(_ i: Int) {
    guard !asked.contains(i) else { return }
    asked.insert(i)
    drop.remove(i)
    need.insert(i)
    queueThumbs()
  }

  private func queueThumbs() {
    guard !thumbsQueued else { return }
    thumbsQueued = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      guard let self else { return }
      self.thumbsQueued = false
      if self.need.isEmpty && self.drop.isEmpty { return }
      self.onThumbs(["need": Array(self.need), "drop": Array(self.drop)])
      self.need = []
      self.drop = []
    }
  }

  func collectionView(
    _ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt indexPath: IndexPath
  ) {
    let i = indexPath.item
    // Scrolled away before it arrived: JS may stop fetching it, and asks again if it comes back.
    if asked.contains(i), (cell as? PhotoCell)?.image == nil {
      asked.remove(i)
      if need.remove(i) == nil { drop.insert(i) }
      queueThumbs()
    }
  }

  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
    for ip in indexPaths { if let p = path(ip.item) { ThumbLoader.shared.load(p, step: step(ip.item), priority: .low) } }
  }

  func collectionView(_ collectionView: UICollectionView, cancelPrefetchingForItemsAt indexPaths: [IndexPath]) {
    for ip in indexPaths { if let p = path(ip.item) { ThumbLoader.shared.cancel(p, step: step(ip.item)) } }
  }

  // MARK: - Taps and scrolling

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    collectionView.deselectItem(at: indexPath, animated: false)
    onTap(["index": indexPath.item])
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard pinch == nil, settling == nil else { return }
    emitScroll(force: false)
    emitVisible()
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    if !decelerate { emitScroll(force: true) }
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { emitScroll(force: true) }
  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { emitScroll(force: true) }

  @objc private func pulled() { onRefresh([:]) }

  /// The offset JS sees: 0 at rest at the top, as the React list reported it.
  private func emitScroll(force: Bool) {
    let now = CACurrentMediaTime()
    if !force && now - lastScrollEvent < 0.032 {
      if !trailingScroll {
        trailingScroll = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in
          self?.trailingScroll = false
          self?.emitScroll(force: true)
        }
      }
      return
    }
    lastScrollEvent = now
    let size = collection.contentSize.height
    onGridScroll([
      "y": collection.contentOffset.y + insetTop,
      "max": max(-inTop, size + inBottom - viewHeight) + insetTop,
      "viewport": viewHeight,
    ])
  }

  private func emitVisible() {
    guard let m = shown else { return }
    let c = collection.contentOffset.y
    // From just below a title laid over the grid, so the first photo is the one the title can name.
    guard let v = m.photos(from: c + insetTop - top, to: c + viewHeight - top), v != lastVisible else { return }
    lastVisible = v
    onVisible(["first": v.0, "last": v.1])
  }

  // MARK: - The denser grid behind a zoom out

  // While a zoom out draws the grid smaller than the view, the grid it is heading for shows behind it, its anchor
  // photo at the fingers too, so the screen stays covered until the snap.
  private var under: UICollectionView?
  private var underModel: GridModel?

  private func showUnder(_ m: GridModel, _ p: Pinch) {
    guard p.scale < 1, !p.released,
      let key = GridMath.neighbour(m.key, columns: columns, ladder: ladder, fewer: false), let b = models[key]
    else { return hideUnder() }
    let v: UICollectionView
    if let made = under {
      v = made
    } else {
      v = UICollectionView(frame: bounds, collectionViewLayout: GridLayout(model: b, top: top))
      v.register(PhotoCell.self, forCellWithReuseIdentifier: PhotoCell.id)
      v.register(HeadingView.self, forSupplementaryViewOfKind: headingKind, withReuseIdentifier: HeadingView.id)
      v.contentInsetAdjustmentBehavior = .never
      v.backgroundColor = .clear
      v.isUserInteractionEnabled = false
      v.isAccessibilityElement = false
      v.accessibilityElementsHidden = true
      v.dataSource = self
      insertSubview(v, belowSubview: collection)
      under = v
    }
    v.frame = bounds
    if underModel?.key != b.key || underModel?.itemCount != b.itemCount {
      underModel = b
      v.setCollectionViewLayout(GridLayout(model: b, top: top), animated: false)
      v.reloadData()
    }
    v.contentInset = collection.adjustedContentInset
    let o = GridMath.anchoredOffset(
      b, item: p.anchor, u: p.u.y, focusY: p.fingersAt.y, top: top, insetTop: inTop, insetBottom: inBottom,
      viewHeight: viewHeight)
    if v.contentOffset.y != o { v.contentOffset = CGPoint(x: 0, y: o) }
    v.isHidden = false
  }

  private func hideUnder() {
    under?.isHidden = true
  }

  // MARK: - Pinch

  // As in Photos: the whole grid scales with the fingers; past a step it snaps to the next column count at once.
  // The photo under the midpoint of the fingers when they land is the anchor: zooming in, it stays under the
  // midpoint through every snap, so pinching in on a bird ends on that bird. Zooming out, the grid shrinks about
  // the middle of the view so the margins stay even, its anchor row at the fingers. What is left of the scale
  // springs away (critically damped); letting go springs the grid back to its own size.

  private struct Pinch {
    var start: Int
    /// The anchor photo and the point of it the fingers met (0 to 1 each way).
    var anchor: Int
    var u: CGPoint
    /// The midpoint of the fingers now, in view points.
    var fingersAt: CGPoint
    /// The gesture's scale when the fingers' part was last reset (the start or a snap), and now.
    var base: CGFloat = 1
    var gesture: CGFloat = 1
    var fingers: CGFloat = 1
    /// Scale left by a snap or a release, springing to 1.
    var rest: CGFloat = 1
    var restV: CGFloat = 0
    /// Once let go: how far the anchor is drawn from where the grid will rest, springing to 0.
    var off = CGPoint.zero
    var offV = CGPoint.zero
    var released = false
    /// Reduce Motion has taken its one step.
    var stepped = false
    var scale: CGFloat { fingers * rest }
  }

  private var pinch: Pinch?
  /// The springs' clock, running from the first snap or the release until the grid is at rest.
  private var settling: CADisplayLink?
  private var lastTick: CFTimeInterval = 0
  private let ticks = UISelectionFeedbackGenerator()

  private var reduceMotion: Bool { UIAccessibility.isReduceMotionEnabled }

  @objc private func pinched(_ g: UIPinchGestureRecognizer) {
    switch g.state {
    case .began: begin(at: g.location(in: self))
    case .changed:
      // The midpoint jumps when a finger lifts; only follow it while both are down.
      if pinch != nil { change(g.scale, at: g.numberOfTouches >= 2 ? g.location(in: self) : nil) }
    case .ended, .cancelled, .failed: if pinch != nil { end(g.scale, g.velocity, keep: g.state == .ended) }
    default: break
    }
  }

  /// The anchor point's place in the view before the pinch's transform.
  private func anchorAt(_ m: GridModel, _ p: Pinch) -> CGPoint {
    let f = m.frame(of: p.anchor)
    return CGPoint(
      x: f.minX + p.u.x * f.width, y: top + f.minY + p.u.y * f.height - collection.contentOffset.y)
  }

  /// The photo drawn under view point `p` now, undoing any transform, and where in it the point is.
  private func photo(under p: CGPoint, in m: GridModel) -> (Int, CGPoint) {
    // A view transform turns about the view's centre.
    let c = CGPoint(x: bounds.midX, y: bounds.midY)
    let d = CGPoint(x: p.x - c.x, y: p.y - c.y).applying(collection.transform.inverted())
    let qx = c.x + d.x
    let qy = c.y + d.y + collection.contentOffset.y - top
    let i = m.photo(near: qx, qy)
    let f = m.frame(of: i)
    return (
      i,
      CGPoint(
        x: f.width > 0 ? min(1, max(0, (qx - f.minX) / f.width)) : 0.5,
        y: f.height > 0 ? min(1, max(0, (qy - f.minY) / f.height)) : 0.5)
    )
  }

  /// Starts a pinch with the fingers' midpoint at `p`, in view points.
  private func begin(at p: CGPoint) {
    guard pinchEnabled, let m = shown, m.itemCount > 0 else { return }
    let (i, u) = photo(under: p, in: m)
    // A pinch during the settle carries on from what is on screen, about the photo now under the fingers.
    let was = pinch
    stopClock()
    collection.setContentOffset(collection.contentOffset, animated: false)
    collection.isScrollEnabled = false
    pinch = Pinch(start: was?.start ?? m.key, anchor: i, u: u, fingersAt: p, rest: was?.scale ?? 1)
    ticks.prepare()
    applyTransform()
    if was != nil { startClock() }
    // The neighbouring grids' tiles around the anchor decode now, so a snap draws them at once.
    for fewer in [true, false] {
      guard let key = GridMath.neighbour(m.key, columns: columns, ladder: ladder, fewer: fewer), let b = models[key]
      else { continue }
      let o = GridMath.anchoredOffset(
        b, item: i, u: u.y, focusY: p.y, top: top, insetTop: inTop, insetBottom: inBottom, viewHeight: viewHeight)
      guard let (first, last) = b.photos(from: o - top, to: o + viewHeight - top) else { continue }
      for j in first...min(last, first + 1200) {
        guard let path = path(j) else { continue }
        let f = b.frame(of: j).size
        let s = ThumbLoader.step(forPoints: max(f.width, f.height), scale: window?.screen.scale ?? 3)
        ThumbLoader.shared.load(path, step: s, priority: .normal)
      }
    }
  }

  private func change(_ scale: CGFloat, at midpoint: CGPoint?) {
    guard var p = pinch, !p.released, let a = shown else { return }
    if let midpoint { p.fingersAt = midpoint }
    p.gesture = scale
    if reduceMotion {
      // No motion: one step at a firm squeeze, landing at once, anchored the same way.
      let s = scale / p.base
      pinch = p
      guard !p.stepped, s > 1.3 || s < 1 / 1.3,
        let key = GridMath.neighbour(a.key, columns: columns, ladder: ladder, fewer: s > 1), let b = models[key]
      else { return }
      pinch?.stepped = true
      snap(to: b)
      return
    }
    p.fingers = GridMath.rubber(scale / p.base)
    pinch = p
    for fewer in [true, false] {
      guard let key = GridMath.neighbour(a.key, columns: columns, ladder: ladder, fewer: fewer), let b = models[key]
      else { continue }
      if GridMath.snaps(scale: p.scale, ratio: GridMath.ratio(a, b, item: p.anchor)) {
        snap(to: b)
        pinch?.base = scale
        break
      }
    }
    applyTransform()
  }

  /// Switches to grid `b` at once, the anchor photo drawn at the size it was, its row at the fingers.
  private func snap(to b: GridModel) {
    guard var p = pinch, let a = shown else { return }
    let drawn = p.scale * a.frame(of: p.anchor).width
    let o = GridMath.anchoredOffset(
      b, item: p.anchor, u: p.u.y, focusY: p.fingersAt.y, top: top, insetTop: inTop, insetBottom: inBottom,
      viewHeight: viewHeight)
    show(b, offset: o)
    ticks.selectionChanged()
    if reduceMotion { return }
    let w = b.frame(of: p.anchor).width
    p.rest = w > 0 ? drawn / w : 1
    p.restV = 0
    p.fingers = 1
    pinch = p
    startClock()
  }

  private func end(_ scale: CGFloat, _ velocity: CGFloat, keep: Bool) {
    guard var p = pinch, let a = shown else { return }
    if reduceMotion || p.stepped { return complete() }
    // A quick flick snaps a step the fingers were heading for.
    if keep {
      let projected = p.scale * (1 + velocity / max(scale, 0.01) * 0.12)
      for fewer in [true, false] {
        guard let key = GridMath.neighbour(a.key, columns: columns, ladder: ladder, fewer: fewer), let b = models[key]
        else { continue }
        if GridMath.snaps(scale: projected, ratio: GridMath.ratio(a, b, item: p.anchor)) {
          snap(to: b)
          break
        }
      }
      p = pinch ?? p
    }
    guard let m = shown else { return complete() }
    // Rest with the anchor's row at the fingers (as far as the grid scrolls), then spring there from what is drawn.
    let drawnAt = drawnAnchor(m, p)
    let o = GridMath.anchoredOffset(
      m, item: p.anchor, u: p.u.y, focusY: p.fingersAt.y, top: top, insetTop: inTop, insetBottom: inBottom,
      viewHeight: viewHeight)
    collection.contentOffset.y = o
    p.rest = p.scale
    p.fingers = 1
    p.released = true
    let target = anchorAt(m, p)
    p.off = CGPoint(x: drawnAt.x - target.x, y: drawnAt.y - target.y)
    p.offV = .zero
    pinch = p
    applyTransform()
    startClock()
  }

  /// Where the anchor point is drawn now: under the fingers while they are down, both ways, except that a grid
  /// as wide as the view never shows past its sides.
  private func drawnAnchor(_ m: GridModel, _ p: Pinch) -> CGPoint {
    let q = anchorAt(m, p)
    if p.released { return CGPoint(x: q.x + p.off.x, y: q.y + p.off.y) }
    return CGPoint(
      x: GridMath.coveredX(want: p.fingersAt.x, x: q.x, scale: p.scale, width: bounds.width), y: p.fingersAt.y)
  }

  private func startClock() {
    guard settling == nil else { return }
    lastTick = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(tick))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    settling = link
  }

  @objc private func tick() {
    guard var p = pinch else { return stopClock() }
    let now = CACurrentMediaTime()
    let dt = CGFloat(min(1.0 / 30, now - lastTick))
    lastTick = now
    var r = p.rest - 1
    GridMath.spring(&r, &p.restV, dt: dt)
    p.rest = 1 + r
    if p.released {
      GridMath.spring(&p.off.x, &p.offV.x, dt: dt)
      GridMath.spring(&p.off.y, &p.offV.y, dt: dt)
    }
    pinch = p
    applyTransform()
    let still = abs(r) < 0.002 && (!p.released || (abs(p.off.x) < 0.3 && abs(p.off.y) < 0.3))
    if still && p.released { complete() } else if still { stopClock() }
  }

  private func stopClock() {
    settling?.invalidate()
    settling = nil
  }

  /// Draws the grid at the pinch's scale with the anchor point where `drawnAnchor` puts it.
  private func applyTransform() {
    guard let p = pinch, let m = shown else {
      collection.transform = .identity
      hideUnder()
      return
    }
    showUnder(m, p)
    let q = anchorAt(m, p)
    let at = drawnAnchor(m, p)
    let s = p.scale
    let c = CGPoint(x: bounds.midX, y: bounds.midY)
    // Scaled by s about q, then moved so q lands on `at`.
    collection.transform = GridMath.transform(
      scale: s, focus: q, shift: CGPoint(x: at.x - q.x, y: at.y - q.y), centre: c)
  }

  /// The grid at rest at its own size; JS hears of a new column count.
  private func complete() {
    guard let start = pinch?.start else { return }
    stopClock()
    pinch = nil
    collection.transform = .identity
    collection.isScrollEnabled = true
    guard let m = shown else { return }
    emitScroll(force: true)
    emitVisible()
    if m.key != start { onColumns(["columns": m.key]) }
  }
}
