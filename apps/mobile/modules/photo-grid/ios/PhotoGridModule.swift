import ExpoModulesCore
import UIKit

struct ItemsRecord: Record {
  @Field var ids: [String] = []
  /// Spoken label of each photo.
  @Field var labels: [String] = []
  @Field var video: [Bool] = []
  /// Each month's heading text and place ("" for none), indexed by a heading row's `month`.
  @Field var titles: [String] = []
  @Field var places: [String] = []
  /// The thumbnail folder (a path or file:// URI); a photo's file is `<id with ~ as _>.img` in it.
  @Field var thumbDir: String = ""
}

struct LayoutRecord: Record {
  /// Column count, or 0 for the aspect-ratio grid.
  @Field var key: Int = 0
  @Field var width: Double = 0
  /// Square side when every tile is square; 0 when `widths` holds each photo's width.
  @Field var cell: Double = 0
  /// Per row: 0 photos, 1 month heading.
  @Field var kind: [Int] = []
  @Field var height: [Double] = []
  @Field var first: [Int] = []
  @Field var count: [Int] = []
  @Field var month: [Int] = []
  @Field var widths: [Double] = []
}

struct StyleRecord: Record {
  @Field var canvas: UIColor? = nil
  @Field var placeholder: UIColor? = nil
  @Field var ink: UIColor? = nil
  @Field var muted: UIColor? = nil
  @Field var titleSize: Double = 20
  @Field var placeSize: Double = 15
  @Field var padding: Double = 20
}

public class PhotoGridModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PhotoGrid")

    View(PhotoGridView.self) {
      Events("onTap", "onVisible", "onGridScroll", "onColumns", "onThumbs", "onRefresh")

      Prop("columns") { (v: PhotoGridView, n: Int) in v.columns = n }
      Prop("aspect") { (v: PhotoGridView, b: Bool) in v.aspect = b }
      Prop("ladder") { (v: PhotoGridView, l: [Int]) in v.ladder = l }
      Prop("denseFrom") { (v: PhotoGridView, n: Int) in v.denseFrom = n }
      Prop("insetTop") { (v: PhotoGridView, n: Double) in v.insetTop = CGFloat(n) }
      Prop("insetBottom") { (v: PhotoGridView, n: Double) in v.insetBottom = CGFloat(n) }
      Prop("automaticInsets") { (v: PhotoGridView, b: Bool) in v.automaticInsets = b }
      Prop("headerHeight") { (v: PhotoGridView, n: Double) in v.headerHeight = CGFloat(n) }
      Prop("pinchEnabled") { (v: PhotoGridView, b: Bool) in v.pinchEnabled = b }
      Prop("refreshEnabled") { (v: PhotoGridView, b: Bool) in v.refreshEnabled = b }
      Prop("refreshing") { (v: PhotoGridView, b: Bool) in v.refreshing = b }
      Prop("gridStyle") { (v: PhotoGridView, s: StyleRecord) in
        var g = GridStyle()
        g.canvas = s.canvas ?? g.canvas
        g.placeholder = s.placeholder ?? g.placeholder
        g.ink = s.ink ?? g.ink
        g.muted = s.muted ?? g.muted
        g.titleSize = CGFloat(s.titleSize)
        g.placeSize = CGFloat(s.placeSize)
        g.padding = CGFloat(s.padding)
        v.style = g
      }

      OnViewDidUpdateProps { (v: PhotoGridView) in v.propsChanged() }

      AsyncFunction("setItems") { (v: PhotoGridView, r: ItemsRecord) in v.setItems(r) }.runOnQueue(.main)
      AsyncFunction("setLayout") { (v: PhotoGridView, r: LayoutRecord) in v.setLayout(r) }.runOnQueue(.main)
      AsyncFunction("thumbsReady") { (v: PhotoGridView, indices: [Int]) in v.thumbsReady(indices) }.runOnQueue(.main)
      AsyncFunction("scrollTo") { (v: PhotoGridView, y: Double, animated: Bool) in v.scroll(to: CGFloat(y), animated: animated) }.runOnQueue(.main)
      AsyncFunction("setHidden") { (v: PhotoGridView, index: Int) in v.setHidden(index) }.runOnQueue(.main)
      AsyncFunction("focus") { (v: PhotoGridView, index: Int) in v.focus(index) }.runOnQueue(.main)
    }
  }
}
