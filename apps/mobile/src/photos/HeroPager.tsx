import { useEffect, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import { useApp } from "../app/AppContext";
import { useTheme } from "../theme/useTheme";
import { Icon, type IconName } from "../ui/Icon";
import { Tap } from "../ui/Tap";
import { useDisplay, useSquare } from "./CachedTile";
import type { Crop } from "./crop";

/** The species' card photo, shown as the hub's square cut to the card crop. */
export interface HeroCover {
  name: string;
  cover: string;
  crop: Crop | null;
}

function Page({
  photoId,
  width,
  height,
  groupIcon,
  groupColor,
  species,
  focus,
  overlay,
}: {
  photoId: string;
  width: number;
  height: number;
  groupIcon: IconName;
  groupColor: string;
  species?: HeroCover;
  focus?: { x: number; y: number };
  overlay?: ReactNode;
}) {
  const { t } = useTranslation();
  const isCover = species?.cover === photoId;
  const display = useDisplay(photoId);
  const square = useSquare("species", species?.name ?? "", isCover ? photoId : null, species?.crop);
  const uri = square ?? display;
  const { colors } = useTheme();
  return (
    <View style={{ width, height, backgroundColor: colors.placeholder }}>
      {uri ? (
        <Image
          accessibilityLabel={t("viewer.photoLabel")}
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          // A reference photo is framed on its subject (the hub's focal point, else the upper third, where a
          // bird's head usually is); the person's own photos keep their crop.
          contentPosition={
            focus
              ? { left: `${Math.round(focus.x * 100)}%`, top: `${Math.round(focus.y * 100)}%` }
              : photoId.startsWith("ref~")
                ? { left: "50%", top: "30%" }
                : "center"
          }
          transition={0}
          // In memory, so the viewer it opens draws this same copy on its first frame.
          cachePolicy="memory-disk"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", opacity: 0.5 }}>
          <Icon name={groupIcon} size={120} color={groupColor} weight="regular" />
        </View>
      )}
      {overlay}
    </View>
  );
}

/** The species page's hero: the card photo at a fixed height, swipe sideways for the other featured photos. */
export function HeroPager({
  ids,
  height,
  groupIcon,
  groupColor,
  species,
  onOpen,
  focus,
  coverOverlay,
}: {
  ids: string[];
  /** Subject points (0 to 1) of reference photos, by id. */
  focus?: Record<string, { x: number; y: number }>;
  height: number;
  groupIcon: IconName;
  groupColor: string;
  species?: HeroCover;
  onOpen?: (photoId: string) => void;
  /** Drawn on the card photo's page while it is the page showing (the cover clip's sound button). */
  coverOverlay?: ReactNode;
}) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { colors } = useTheme();
  const [page, setPage] = useState(0);
  const { media } = useApp();
  // The viewer opens on each photo's thumbnail: decoded ahead, it is there on the first frame.
  const key = ids.join("|");
  useEffect(() => {
    const uris = ids.flatMap((id) => media.thumbSaved(id) ?? []);
    if (uris.length) void Image.prefetch(uris, "memory-disk").catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the ids' values
  }, [media, key]);
  if (!ids.length)
    return (
      <View
        style={{ width, height, backgroundColor: colors.placeholder, alignItems: "center", justifyContent: "center" }}
      >
        <View style={{ opacity: 0.5 }}>
          <Icon name={groupIcon} size={120} color={groupColor} weight="regular" />
        </View>
      </View>
    );
  return (
    <View style={{ width, height }}>
      <FlatList
        data={ids}
        horizontal
        pagingEnabled
        keyExtractor={(i) => i}
        extraData={page}
        showsHorizontalScrollIndicator={false}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item, index }) => {
          const content = (
            <Page
              photoId={item}
              width={width}
              height={height}
              groupIcon={groupIcon}
              groupColor={groupColor}
              species={species}
              focus={focus?.[item]}
              overlay={index === page && species?.cover === item ? coverOverlay : null}
            />
          );
          return onOpen ? (
            <Tap label={t("viewer.photoLabel")} role="imagebutton" onPress={() => onOpen(item)}>
              {content}
            </Tap>
          ) : (
            content
          );
        }}
      />
      {ids.length > 1 ? (
        <View
          style={{
            position: "absolute",
            bottom: 10,
            left: 0,
            right: 0,
            flexDirection: "row",
            justifyContent: "center",
            gap: 6,
          }}
          pointerEvents="none"
        >
          {ids.map((id, i) => (
            <View
              key={id}
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: colors.canvas,
                opacity: i === page ? 0.95 : 0.45,
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
