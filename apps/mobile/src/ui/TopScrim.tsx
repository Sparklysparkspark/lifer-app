import { View } from "react-native";
import { TITLE_SCRIM, pageScrim } from "../theme/theme";
import { useTheme } from "../theme/useTheme";

/** A soft gradient across the top of a photo grid, under its title and over the photos, as in Photos. Never
 *  takes a touch. `photo`: dark, for white text over photos; `page`: the page colour, for the bar's own ink. */
export function TopScrim({ height, tone }: { height: number; tone: "photo" | "page" }) {
  const { colors } = useTheme();
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height,
        backgroundImage: tone === "photo" ? TITLE_SCRIM : pageScrim(colors.canvas),
      }}
    />
  );
}
