// The pieces of Identify once a photo is matched on the phone: the top pick, the genus hint when no
// species is sure, the other suggestions with their lifer verdicts, placeholders while it matches,
// the download offer and the note when the computer disagrees with a chosen species.
import { Text, View } from "react-native";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import type { ProbableGroup, SpeciesSuggestion } from "@lifer/shared";
import { referenceId } from "../../media/cache";
import { CachedTile } from "../../photos/CachedTile";
import type { SpeciesRow } from "../../store/marks";
import { radius, spacing, type } from "../../theme/theme";
import { useTheme } from "../../theme/useTheme";
import { Button, Icon, InsetGroup, ListRow, Spinner, Tap } from "../../ui";
import { verdictShort } from "./verdict";

const THUMB = 52;
/** A species search result's photo: big enough to tell look-alikes apart, as in Apple's own search lists. */
export const SEARCH_THUMB = 60;

type Status = Pick<SpeciesRow, "status" | "photos">;
const NONE: Status = { status: "none", photos: 0 };

/** The person's own best photo of the species, else its reference photo. */
export function SpeciesThumb({
  scientificName,
  row,
  size = THUMB,
}: {
  scientificName: string;
  row?: SpeciesRow;
  size?: number;
}) {
  return <CachedTile photoId={row?.coverPhotoId ?? referenceId(scientificName)} size={size} width={size} rounded />;
}

const nameOf = (s: SpeciesSuggestion, row?: SpeciesRow) => row?.commonName ?? s.common_name ?? s.scientific_name;

/** The confident top pick: lifer verdict first, then the name and match. */
export function TopPick({ s, row, onPress }: { s: SpeciesSuggestion; row?: SpeciesRow; onPress: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const name = nameOf(s, row);
  const verdict = t(verdictShort(row ?? NONE));
  const match = t("identify.match", { percent: s.matchPercent ?? 0 });
  return (
    <Tap label={`${verdict}. ${name}. ${match}`} onPress={onPress} style={{ marginHorizontal: spacing.gutter }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          padding: 14,
          borderRadius: radius.group,
          backgroundColor: colors.fill,
        }}
      >
        <SpeciesThumb scientificName={s.scientific_name} row={row} size={64} />
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={{ color: colors.link, fontSize: type.subheadline.size, fontWeight: "500" }}>{verdict}</Text>
          <Text style={{ color: colors.ink, fontSize: type["title-3"].size, fontWeight: "700" }}>{name}</Text>
          <Text style={{ color: colors.muted, fontSize: type.subheadline.size }}>{match}</Text>
        </View>
        <Icon name="chevronRight" size={15} color={colors.muted} weight="semibold" />
      </View>
    </Tap>
  );
}

/** "Probably an Empidonax": heads the list when no single species is sure. */
export function ProbableCard({ group }: { group: ProbableGroup }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const article = /^[aeiou]/i.test(group.name) ? "an" : "a";
  return (
    <View
      accessible
      style={{
        marginHorizontal: spacing.gutter,
        padding: spacing.item,
        borderRadius: radius.group,
        backgroundColor: colors.fill,
        gap: 4,
      }}
    >
      <Text style={{ color: colors.ink, fontSize: type["title-3"].size, fontWeight: "700" }}>
        {t("identify.probably", { article })}{" "}
        <Text style={{ fontStyle: group.rank === "genus" ? "italic" : "normal" }}>{group.name}</Text>
      </Text>
      <Text style={{ color: colors.ink, fontSize: type.subheadline.size }}>{t("identify.lookAlike")}</Text>
    </View>
  );
}

export function SuggestionRows({
  items,
  rows,
  onPress,
}: {
  items: SpeciesSuggestion[];
  rows: ReadonlyMap<string, SpeciesRow>;
  onPress: (s: SpeciesSuggestion) => void;
}) {
  const { t } = useTranslation();
  return (
    <InsetGroup>
      {items.map((s) => {
        const row = rows.get(s.scientific_name);
        return (
          <ListRow
            key={s.scientific_name}
            title={nameOf(s, row)}
            subtitle={t(verdictShort(row ?? NONE))}
            value={t("identify.percent", { percent: s.matchPercent ?? 0 })}
            leadingSize={THUMB}
            leading={<SpeciesThumb scientificName={s.scientific_name} row={row} />}
            onPress={() => onPress(s)}
          />
        );
      })}
    </InsetGroup>
  );
}

/** The desktop's "Finding species suggestions", with rows where the answers will land so nothing jumps. */
export function Matching() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const bar = (w: number) => <View style={{ width: w, height: 14, borderRadius: 7, backgroundColor: colors.fill }} />;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: spacing.page }}>
        <Spinner small label={t("identify.matching")} />
        <Text style={{ color: colors.muted, fontSize: type.body.size }}>{t("identify.matching")}</Text>
      </View>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <InsetGroup>
          {[180, 140, 200].map((w) => (
            <View key={w} style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12 }}>
              <View style={{ width: THUMB, height: THUMB, borderRadius: 10, backgroundColor: colors.fill }} />
              <View style={{ gap: 8 }}>
                {bar(w)}
                {bar(w * 0.6)}
              </View>
            </View>
          ))}
        </InsetGroup>
      </View>
    </View>
  );
}

/** The first-use offer of the model download. */
export function OfferCard({
  size,
  onDownload,
  onLater,
}: {
  size: string | null;
  onDownload: () => void;
  onLater: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View
      style={{
        marginHorizontal: spacing.gutter,
        padding: spacing.item,
        borderRadius: radius.group,
        backgroundColor: colors.fill,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Icon name="download" size={24} color={colors.link} />
        <Text
          accessibilityRole="header"
          style={{ color: colors.ink, fontSize: type.headline.size, fontWeight: "700", flexShrink: 1 }}
        >
          {t("identify.offerTitle")}
        </Text>
      </View>
      <Text style={{ color: colors.ink, fontSize: type.body.size }}>{t("identify.offerLine")}</Text>
      <Text style={{ color: colors.muted, fontSize: type.footnote.size }}>
        {size ? t("identify.offerSize", { size }) : t("identify.offerNoSize")}
      </Text>
      <View style={{ flexDirection: "row", gap: 10, paddingTop: 6 }}>
        <Button label={t("identify.download")} onPress={onDownload} grow={1} />
        <Button variant="secondary" label={t("regionsSetup.skip")} onPress={onLater} grow={1} />
      </View>
    </View>
  );
}

/** The computer's confident pick differs from a species the person chose: said once, theirs stays. */
export function DisagreeCard({
  photoUri,
  scientificName,
  name,
  onCompare,
  onKeep,
}: {
  /** The person's photo, so the note says which check it is about. */
  photoUri: string | null;
  scientificName: string;
  name: string;
  onCompare: () => void;
  onKeep: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        marginHorizontal: spacing.gutter,
        padding: 14,
        borderRadius: radius.group,
        backgroundColor: colors.fill,
        gap: 12,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        {photoUri ? (
          <Image
            source={{ uri: photoUri }}
            style={{ width: 44, height: 44, borderRadius: 10 }}
            contentFit="cover"
            transition={0}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <SpeciesThumb scientificName={scientificName} size={44} />
        )}
        <Text style={{ flex: 1, color: colors.ink, fontSize: type.body.size }}>
          {t("identify.hubSuggests")} <Text style={{ fontWeight: "700" }}>{name}</Text>.
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button variant="secondary" compact label={t("identify.compare")} onPress={onCompare} grow={1} />
        <Button variant="plain" compact label={t("identify.keepMine")} onPress={onKeep} grow={1} />
      </View>
    </View>
  );
}
