import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { MONTH_KEYS } from "../labels";
import { type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";

/** The weeks a species is recorded in, as small bars under month initials, like the desktop's chart.
 *  Nothing at all for no data (all zero), never an empty chart. */
export function SeasonChart({ weeks, label, height = 44 }: { weeks: number[]; label: string; height?: number }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const max = Math.max(...weeks);
  if (!(max > 0)) return null;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <View style={{ height, flexDirection: "row", alignItems: "flex-end", gap: 1.5 }}>
        {weeks.map((v, i) => (
          <View
            key={i}
            style={{
              flex: 1,
              // A recorded week never vanishes into the baseline.
              height: v > 0 ? Math.max((v / max) * height, 3) : 1,
              borderRadius: 1.5,
              backgroundColor: v > 0 ? colors.accent : colors.sep,
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: "row", marginTop: 4 }}>
        {MONTH_KEYS.map((k) => (
          <Text
            key={k}
            maxFontSizeMultiplier={1.6}
            style={{ flex: 1, textAlign: "center", color: colors.muted, fontSize: type.micro.size }}
          >
            {t(k).slice(0, 1)}
          </Text>
        ))}
      </View>
    </View>
  );
}
