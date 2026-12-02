package app.lifer.photogrid

import android.view.View
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class ItemsRecord : Record {
  @Field val ids: List<String> = emptyList()
  /** Spoken label of each photo. */
  @Field val labels: List<String> = emptyList()
  @Field val video: List<Boolean> = emptyList()
  /** Each month's heading text and place ("" for none), indexed by a heading row's `month`. */
  @Field val titles: List<String> = emptyList()
  @Field val places: List<String> = emptyList()
  /** The thumbnail folder (a path or file:// URI); a photo's file is `<id with ~ as _>.img` in it. */
  @Field val thumbDir: String = ""
}

class LayoutRecord : Record {
  /** Column count, or 0 for the aspect-ratio grid. */
  @Field val key: Int = 0
  @Field val width: Double = 0.0
  /** Square side when every tile is square; 0 when `widths` holds each photo's width. */
  @Field val cell: Double = 0.0
  /** Per row: 0 photos, 1 month heading. */
  @Field val kind: List<Int> = emptyList()
  @Field val height: List<Double> = emptyList()
  @Field val first: List<Int> = emptyList()
  @Field val count: List<Int> = emptyList()
  @Field val month: List<Int> = emptyList()
  @Field val widths: List<Double> = emptyList()
}

/** Colours arrive from processColor, which on Android is already a signed ARGB int. */
class StyleRecord : Record {
  @Field val canvas: Int? = null
  @Field val placeholder: Int? = null
  @Field val ink: Int? = null
  @Field val muted: Int? = null
  @Field val titleSize: Double = 20.0
  @Field val placeSize: Double = 15.0
  @Field val padding: Double = 20.0
}

class PhotoGridModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PhotoGrid")

    View(PhotoGridView::class) {
      Events("onTap", "onVisible", "onGridScroll", "onColumns", "onThumbs", "onRefresh")

      Prop("columns") { v: PhotoGridView, n: Int -> v.columns = n }
      Prop("aspect") { v: PhotoGridView, b: Boolean -> v.aspect = b }
      Prop("ladder") { v: PhotoGridView, l: List<Int> -> v.ladder = l }
      Prop("denseFrom") { v: PhotoGridView, n: Int -> v.denseFrom = n }
      Prop("insetTop") { v: PhotoGridView, n: Double -> v.insetTop = n }
      Prop("insetBottom") { v: PhotoGridView, n: Double -> v.insetBottom = n }
      // Android lists have no automatic inset to opt into; JS sends the bars' room as insets.
      Prop("automaticInsets") { _: PhotoGridView, _: Boolean -> }
      Prop("headerHeight") { v: PhotoGridView, n: Double -> v.headerHeight = n }
      Prop("pinchEnabled") { v: PhotoGridView, b: Boolean -> v.pinchEnabled = b }
      Prop("refreshEnabled") { v: PhotoGridView, b: Boolean -> v.refreshEnabled = b }
      Prop("refreshing") { v: PhotoGridView, b: Boolean -> v.refreshing = b }
      Prop("gridStyle") { v: PhotoGridView, s: StyleRecord ->
        val g = GridStyle()
        v.style = GridStyle(
          canvas = s.canvas ?: g.canvas,
          placeholder = s.placeholder ?: g.placeholder,
          ink = s.ink ?: g.ink,
          muted = s.muted ?: g.muted,
          titleSize = s.titleSize,
          placeSize = s.placeSize,
          padding = s.padding,
        )
      }

      OnViewDidUpdateProps { v: PhotoGridView -> v.propsChanged() }

      // The React list header is mounted inside the scrolling content, above the first row.
      GroupView<PhotoGridView> {
        AddChildView { parent, child: View, index -> parent.headerHost.addView(child, index) }
        GetChildCount { parent -> parent.headerHost.childCount }
        GetChildViewAt { parent, index -> parent.headerHost.getChildAt(index) }
        RemoveChildView { parent, child: View -> parent.headerHost.removeView(child) }
        RemoveChildViewAt { parent, index -> parent.headerHost.removeViewAt(index) }
      }

      AsyncFunction("setItems") { v: PhotoGridView, r: ItemsRecord -> v.setItems(r) }.runOnQueue(Queues.MAIN)
      AsyncFunction("setLayout") { v: PhotoGridView, r: LayoutRecord -> v.setLayout(r) }.runOnQueue(Queues.MAIN)
      AsyncFunction("thumbsReady") { v: PhotoGridView, indices: List<Int> -> v.thumbsReady(indices) }.runOnQueue(Queues.MAIN)
      AsyncFunction("scrollTo") { v: PhotoGridView, y: Double, animated: Boolean -> v.scrollTo(y, animated) }.runOnQueue(Queues.MAIN)
      AsyncFunction("setHidden") { v: PhotoGridView, index: Int -> v.setHidden(index) }.runOnQueue(Queues.MAIN)
      AsyncFunction("focus") { v: PhotoGridView, index: Int -> v.focus(index) }.runOnQueue(Queues.MAIN)
    }
  }
}
