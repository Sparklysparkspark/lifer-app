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
    if collection.frame != bounds { collection.frame = bounds }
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
      show(m, offset: clamp(pendingOffset ?? -inTop, m))
      pendingOffset = nil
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
    guard let m = shown else { return 0 }
    return min(m.itemCount, ids.count)
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: PhotoCell.id, for: indexPath) as! PhotoCell
    let i = indexPath.item
    let dense = (shown?.key ?? 0) >= denseFrom
    cell.gap = dense ? 0.5 : 1
    cell.edge = style.canvas
    cell.contentView.backgroundColor = style.placeholder
    cell.show(video: !dense && i < video.count && video[i])
    cell.accessibilityLabel = i < labels.count ? labels[i] : nil
    cell.contentView.alpha = i == hiddenIndex ? 0 : 1
    if cell.photo != i { cell.image = nil }
    cell.photo = i
    loadImage(cell, i)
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

  private func step(_ i: Int) -> Int {
    let f = shown?.frame(of: i).size ?? CGSize(width: 100, height: 100)
    return ThumbLoader.step(forPoints: max(f.width, f.height), scale: window?.screen.scale ?? 3)
  }

  private func loadImage(_ cell: PhotoCell, _ i: Int) {
    guard let p = path(i) else { return }
    let s = step(i)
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

  // MARK: - Pinch

  private struct Pinch {
    var start: Int
    var anchor: Int
    var u: CGFloat
    var focusY: CGFloat
    /// The gesture's scale at which the current grid `blend.a` was drawn at rest.
    var base: CGFloat
    var ratio: CGFloat = 1
    var stepped = false
    let blend: BlendLayout
  }

  private var pinch: Pinch?
  private var settling: CADisplayLink?
  private var settleFrom: CGFloat = 0
  private var settleTo: CGFloat = 0
  private var settleStart: CFTimeInterval = 0
  private let ticks = UISelectionFeedbackGenerator()

  private var reduceMotion: Bool { UIAccessibility.isReduceMotionEnabled }

  @objc private func pinched(_ g: UIPinchGestureRecognizer) {
    switch g.state {
    case .began: begin(g as UIPinchGestureRecognizer)
    case .changed: if pinch != nil { change(g.scale) }
    case .ended, .cancelled, .failed: if pinch != nil { end(g.scale, g.velocity, keep: g.state == .ended) }
    default: break
    }
  }

  private func begin(_ g: UIPinchGestureRecognizer) { begin(at: g.location(in: collection)) }

  /// Starts a pinch with the fingers meeting at `p`, in the collection view's content.
  private func begin(at p: CGPoint) {
    guard pinchEnabled, let m = shown, m.itemCount > 0 else { return }
    if settling != nil { finishSettle() }
    guard let a = shown else { return }
    let c = collection.contentOffset.y
    collection.setContentOffset(CGPoint(x: 0, y: c), animated: false)
    collection.isScrollEnabled = false
    let i = a.photo(near: p.x, p.y - top)
    let f = a.frame(of: i)
    let u = f.height > 0 ? min(1, max(0, (p.y - top - f.minY) / f.height)) : 0.5
    let size = CGSize(width: collection.contentSize.width, height: max(collection.contentSize.height, c + viewHeight))
    let blend = BlendLayout(a: a, oa: c, top: top, base: c, size: size)
    blend.focus = p
    pinch = Pinch(start: a.key, anchor: i, u: u, focusY: p.y - c, base: 1, blend: blend)
    if !reduceMotion { collection.setCollectionViewLayout(blend, animated: false) }
    ticks.prepare()
  }

  private func change(_ scale: CGFloat) {
    guard var p = pinch, !p.stepped else { return }
    let blend = p.blend
    let s = scale / p.base
    let fewer = s >= 1
    guard let key = GridMath.neighbour(blend.a.key, columns: columns, ladder: ladder, fewer: fewer), let b = models[key]
    else {
      blend.b = nil
      blend.progress = 0
      blend.invalidateLayout()
      return
    }
    if blend.b?.key != key {
      blend.b = b
      blend.ob = GridMath.anchoredOffset(
        b, item: p.anchor, u: p.u, focusY: p.focusY, top: top, insetTop: inTop, insetBottom: inBottom,
        viewHeight: viewHeight)
      p.ratio = GridMath.ratio(blend.a, b, item: p.anchor)
    }
    if reduceMotion {
      // No motion: one step at a firm squeeze, landing at once, anchored the same way.
      if fewer ? s > 1.3 : s < 1 / 1.3 {
        p.stepped = true
        pinch = p
        ticks.selectionChanged()
        show(b, offset: blend.ob)
      }
      return
    }
    let raw = (s - 1) / (p.ratio - 1)
    if raw >= 1, let next = GridMath.neighbour(key, columns: columns, ladder: ladder, fewer: fewer), models[next] != nil {
      // Past this step with another beyond: carry on from it in the same pinch.
      blend.a = b
      blend.oa = blend.ob
      blend.b = nil
      p.base *= p.ratio
      pinch = p
      ticks.selectionChanged()
      return change(scale)
    }
    pinch = p
    blend.progress = GridMath.progress(scale: s, ratio: p.ratio)
    blend.invalidateLayout()
  }

  private func end(_ scale: CGFloat, _ velocity: CGFloat, keep: Bool) {
    guard let p = pinch else { return }
    if p.stepped || reduceMotion {
      return complete(p.stepped ? shown : p.blend.a, offset: collection.contentOffset.y, layoutShown: true)
    }
    let blend = p.blend
    var finish = false
    if keep, blend.b != nil {
      // Where the fingers were heading: a quick flick finishes a step that is not yet half way.
      let projected = (scale + velocity * 0.15) / p.base
      finish = (projected - 1) / (p.ratio - 1) > 0.5
    }
    settleFrom = blend.progress
    settleTo = finish ? 1 : 0
    settleStart = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(tick))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    settling = link
  }

  private static let settleDuration: CFTimeInterval = 0.3

  @objc private func tick() {
    guard let p = pinch else { return finishSettle() }
    let t = min(1, (CACurrentMediaTime() - settleStart) / PhotoGridView.settleDuration)
    let eased = 1 - pow(1 - t, 3)
    p.blend.progress = settleFrom + (settleTo - settleFrom) * eased
    p.blend.invalidateLayout()
    if t >= 1 { finishSettle() }
  }

  private func finishSettle() {
    settling?.invalidate()
    settling = nil
    guard let p = pinch else { return }
    let blend = p.blend
    if settleTo == 1, let b = blend.b {
      complete(b, offset: blend.ob, layoutShown: false)
    } else {
      complete(blend.a, offset: blend.oa, layoutShown: false)
    }
  }

  /// Puts the grid a pinch ended on at rest and tells JS when its column count changed.
  private func complete(_ m: GridModel?, offset: CGFloat, layoutShown: Bool) {
    guard let start = pinch?.start else { return }
    pinch = nil
    collection.isScrollEnabled = true
    guard let m else { return }
    if !layoutShown || shown?.key != m.key { show(m, offset: offset) }
    if m.key != start {
      if !reduceMotion { ticks.selectionChanged() }
      onColumns(["columns": m.key])
    }
  }
}
