package app.lifer.photogrid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GridModelTest {
  // 3 across, 120 pt squares at 2x: a heading (month 0), a full row, a heading (month 1), a short row.
  private val squares = GridModel(
    3, 120.0, listOf(1, 0, 1, 0), listOf(44.0, 120.0, 44.0, 120.0),
    intArrayOf(0, 0, 3, 3), intArrayOf(0, 3, 0, 2), intArrayOf(0, -1, 1, -1), emptyList(), 2f,
  )
  // 1 across, photos in their own shape.
  private val fit = GridModel(
    1, 0.0, listOf(1, 0, 0, 1, 0, 0), listOf(44.0, 240.0, 360.0, 44.0, 200.0, 360.0),
    intArrayOf(0, 0, 1, 2, 2, 3), intArrayOf(0, 1, 1, 0, 1, 1), intArrayOf(0, -1, -1, 1, -1, -1),
    listOf(360.0, 360.0, 360.0, 360.0), 2f,
  )

  @Test fun rowsInPixels() {
    assertEquals(5, squares.itemCount)
    assertEquals(656, squares.total)
    assertEquals(Box(240, 416, 480, 656), squares.frame(4))
    assertEquals(2, squares.headingRow[1])
  }

  @Test fun photoNear() {
    assertEquals(1, squares.photoNear(260, 100))
    assertEquals(3, squares.photoNear(20, 340))
    assertEquals(4, squares.photoNear(600, 500))
    assertEquals(4, squares.photoNear(0, 2000))
    assertEquals(0, squares.photoNear(0, -5))
    assertEquals(0 to 2, squares.photos(0, 200))
    assertNull(squares.photos(700, 900))
  }

  @Test fun anchoredScrollKeepsThePointUnderTheFingers() {
    // Photo 3 in 1 across starts at (44 + 240 + 360 + 44 + 200) x 2 px; header 100, padding 50, half way down it.
    assertEquals(1776, fit.frame(3).top)
    val y = GridMath.anchoredScroll(fit, 3, 0.5f, 600f, 100, 50, 40, 800)
    assertEquals(50 + 100 + 1776 + 360 - 600, y)
    assertEquals(0, GridMath.anchoredScroll(fit, 0, 0f, 790f, 100, 50, 40, 800))
    assertEquals(100 + fit.total + 50 + 40 - 800, GridMath.anchoredScroll(fit, 3, 1f, 0f, 100, 50, 40, 800))
  }

  @Test fun stepsWithoutABareEdgeOrAWobble() {
    val r = GridMath.ratio(squares, fit, 3)
    assertEquals(Math.sqrt(360.0 * 360 / (120 * 120)).toFloat(), r, 0.001f)
    // In: once the photo reaches the next size. Out: as soon as the grid would shrink.
    assertFalse(GridMath.steps(1.5f, 1.5f))
    assertTrue(GridMath.steps(1.54f, 1.5f))
    assertFalse(GridMath.steps(0.99f, 1 / 1.5f))
    assertTrue(GridMath.steps(0.97f, 1 / 1.5f))
    // Just after a step either way the drawn scale is short of the way back.
    assertFalse(GridMath.steps(1.54f / 1.5f, 1 / 1.5f))
    assertFalse(GridMath.steps(0.97f * 1.5f, 1.5f))
  }

  @Test fun ladder() {
    val ladder = listOf(1, 2, 3, 5, 7, 9, 12, 16)
    assertEquals(2, GridMath.neighbour(3, 3, ladder, true))
    assertNull(GridMath.neighbour(16, 16, ladder, false))
    assertEquals(7, GridMath.neighbour(0, 5, ladder, false))
    assertNull(GridMath.neighbour(4, 4, ladder, true))
  }

  @Test fun thumbnails() {
    assertEquals(96, GridMath.step(60))
    assertEquals(768, GridMath.step(1080))
    assertEquals(4, GridMath.sampleSize(1600, 1200, 300))
    assertEquals(1, GridMath.sampleSize(100, 100, 96))
    assertEquals("/t/a_b_c.img", GridMath.thumbPath("/t", "a~b~c"))
    assertFalse(GridMath.thumbPath("/t", "x").contains("~"))
  }
}
