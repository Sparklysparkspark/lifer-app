import { ActivityIndicator } from "react-native";
import { useTheme } from "../theme/useTheme";

export function Spinner({ label, small, color }: { label: string; small?: boolean; color?: string }) {
  const { colors } = useTheme();
  return (
    <ActivityIndicator accessibilityLabel={label} size={small ? "small" : "large"} color={color ?? colors.muted} />
  );
}
