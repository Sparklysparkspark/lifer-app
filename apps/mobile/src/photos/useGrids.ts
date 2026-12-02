import { useMemo } from "react";
import { useWindowDimensions } from "react-native";
import { sizeClassOf } from "../ui/sizeClass";
import { buildGrid, type Grid, type Shaped } from "./layout";
import { FIT_UPTO, SEAMLESS_FROM } from "./pinch";

/** The grid laid out for every column count a pinch can reach (each built once, when first asked for), and the
 *  one showing now. Shared by the React and the native grid so both draw the same rows. */
export function useGrids(
  photos: Shaped[],
  o: { byMonth?: boolean; continuous?: boolean; columns: number; aspect?: boolean },
) {
  const { width, fontScale: scale } = useWindowDimensions();
  const { byMonth, continuous, columns, aspect } = o;
  // The heading grows with Dynamic Type and wraps to two lines; its row height is fixed so the list can skip measuring.
  const lines = scale > 1.3 ? 3 : 1;
  const headingHeight = Math.round(18 + 26 * Math.min(scale, 3.2) * lines);
  const gridFor = useMemo(() => {
    const built = new Map<number, Grid>();
    return (n: number): Grid => {
      let g = built.get(n);
      if (!g) {
        const withHeadings = !!byMonth && !continuous && n < SEAMLESS_FROM;
        g = buildGrid(photos, { width, headingHeight, withHeadings }, { columns: n, fit: n <= FIT_UPTO });
        built.set(n, g);
      }
      return g;
    };
  }, [photos, width, headingHeight, byMonth, continuous]);
  const aspectGrid = useMemo(
    () =>
      aspect
        ? buildGrid(
            photos,
            { width, headingHeight, withHeadings: !!byMonth && !continuous },
            { aspect: sizeClassOf(width) === "compact" ? 130 : 200 },
          )
        : null,
    [photos, width, headingHeight, byMonth, continuous, aspect],
  );
  const grid = aspectGrid ?? gridFor(columns);
  return { grid, gridFor, aspectGrid, width, headingHeight, lines };
}
