import { Text, View } from "react-native";
import type { SquareKind } from "../media/cache";
import type { Crop } from "../photos/crop";
import { useFeatured } from "../photos/CachedTile";
import { radius, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { CroppedImage } from "./CroppedImage";
import { Icon, type IconName } from "./Icon";
import { Tap } from "./Tap";

interface Props {
  kind: SquareKind;
  id: string;
  name: string;
  /** The line under the name: a count, or dates. */
  detail: string;
  coverPhotoId: string | null | undefined;
  crop?: Crop | null;
  /** Shown on the placeholder when there is no cover. */
  icon: IconName;
  label: string;
  onPress: () => void;
}

/** A square cover with its name and one line under it, as Photos shows albums. Albums and trips both use it. */
export function CoverCard({ kind, id, name, detail, coverPhotoId, crop: chosen, icon, label, onPress }: Props) {
  const { colors } = useTheme();
  const { uri, crop } = useFeatured(kind, id, coverPhotoId, chosen);
  return (
    <Tap label={label} onPress={onPress} style={{ flex: 1 }}>
      <View
        style={{
          aspectRatio: 1,
          borderRadius: radius.cover,
          overflow: "hidden",
          backgroundColor: colors.placeholder,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {uri ? (
          <CroppedImage uri={uri} crop={crop} />
        ) : (
          <Icon name={icon} size={40} color={colors.muted} weight="regular" />
        )}
      </View>
      <Text
        numberOfLines={2}
        style={{ color: colors.ink, fontSize: type.subheadline.size, fontWeight: "600", marginTop: 6 }}
      >
        {name}
      </Text>
      <Text numberOfLines={1} style={{ color: colors.muted, fontSize: type.subheadline.size }}>
        {detail}
      </Text>
    </Tap>
  );
}
