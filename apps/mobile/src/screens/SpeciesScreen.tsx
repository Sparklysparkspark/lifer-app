import { useState } from "react";
import { CoverSoundButton } from "../ui/CoverLoop";
import { Share, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useApp, useLocal } from "../app/AppContext";
import { useCollectionView } from "../collection/view";
import { useHeader } from "../navigation/useHeader";
import { useNav, type RootParams } from "../navigation/types";
import { HeroPager } from "../photos/HeroPager";
import { PhotoGrid } from "../photos/PhotoGrid";
import { referenceId, useReferenceCredit, useReferenceGallery } from "../photos/reference";
import { regionTier, speciesFacts } from "../store/browse";
import { speciesPhotos, type PhotoSort } from "../store/library";
import { getMark, getSpecies } from "../store/marks";
import { listRegions } from "../store/regions";
import { groupOf } from "../theme/groups";
import { type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Button, Icon, Note, SeasonChart, SectionHeader, showActions, type IconName } from "../ui";
import { dateText } from "../format/dates";
import { useSpeciesActions } from "./parts/useSpeciesActions";
import { useSpeciesAbout } from "./parts/useSpeciesAbout";
import { kindPills, tierPills } from "../collection/tiers";
import { TierLabel } from "../ui/TierLabel";

const HERO = 340;
const SORTS: PhotoSort[] = ["best", "newest", "oldest"];
const SORT_LABEL: Record<PhotoSort, string> = {
  best: "species.sortBest",
  newest: "species.sortNewest",
  oldest: "species.sortOldest",
};

/** A species: its photos, a one line summary, the desktop's description and weekly chart; status in the toolbar. */
export function SpeciesScreen({ route }: { route: { params: RootParams["Species"] } }) {
  const { scientificName } = route.params;
  const { t } = useTranslation();
  const { colors } = useTheme();
  const nav = useNav();
  const app = useApp();
  const { view } = useCollectionView();
  const [sort, setSort] = useState<PhotoSort>("best");
  const [more, setMore] = useState(false);
  const actions = useSpeciesActions();
  const { data } = useLocal(
    async (db) => ({
      species: await getSpecies(db, scientificName),
      mark: await getMark(db, scientificName),
      // The hero takes the best few whatever the grid is sorted by.
      photos: await speciesPhotos(db, scientificName, "best", 6),
      all: await speciesPhotos(db, scientificName, sort),
      facts: await speciesFacts(db, scientificName),
      regions: await listRegions(db),
      localTier: view.region ? await regionTier(db, view.region, scientificName) : null,
    }),
    [scientificName, sort, view.region],
  );
  const species = data?.species ?? null;
  const target = {
    scientificName,
    commonName: species?.commonName ?? null,
    status: species?.status ?? ("none" as const),
    isTarget: !!data?.mark?.isTarget,
  };
  const name = species?.commonName ?? scientificName;
  const noOwnPhotos = !!data && data.all.length === 0;
  const credit = useReferenceCredit(scientificName, noOwnPhotos);
  const hubRegion = (view.region && data?.regions.find((r) => r.key === view.region)?.hubRegionId) || null;
  const about = useSpeciesAbout(scientificName, hubRegion);
  const references = useReferenceGallery(scientificName, noOwnPhotos);

  useHeader({
    noAccount: true,
    overPhoto: true,
    options: {
      title: "",
      headerTransparent: true,
      headerStyle: { backgroundColor: "transparent" },
      headerLargeStyle: { backgroundColor: "transparent" },
      scrollEdgeEffects: { top: "hidden" },
    },
    // Status and Share sit in the bar, grouped into one glass capsule by iOS, so nothing floats over the page.
    // Each names what it will do; the accent tint shows the state.
    items: [
      ...(target.status === "photographed"
        ? []
        : [
            {
              type: "button",
              key: "seen",
              label: t(target.status === "seen" ? "species.unmarkSeen" : "species.markSeen"),
              icon: "seen",
              tint: target.status === "seen" ? colors.link : undefined,
              onPress: () => void actions.toggleSeen(target),
            } as const,
          ]),
      {
        type: "button",
        key: "target",
        label: t(target.isTarget ? "species.unmarkTarget" : "species.markTarget"),
        icon: "target",
        tint: target.isTarget ? colors.link : undefined,
        onPress: () => void actions.toggleTarget(target),
      },
      {
        type: "button",
        key: "share",
        label: t("common.share"),
        icon: "share",
        onPress: () => void Share.share({ message: name }),
      },
      {
        type: "menu",
        key: "more",
        label: t("common.more"),
        icon: "more",
        items: [
          {
            type: "action",
            label: t("species.openInCollection"),
            icon: "collection",
            onPress: () => nav.navigate("Tabs", { screen: "Collection" }),
          },
          {
            type: "submenu",
            label: t("species.sortPhotos"),
            inline: true,
            items: SORTS.map((v) => ({
              type: "action",
              label: t(SORT_LABEL[v]),
              checked: v === sort,
              onPress: () => setSort(v),
            })),
          },
        ],
      },
    ],
  });

  if (!data) return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;
  const { mark, photos, facts, all } = data;
  const shaped = all.map((p) => ({ ...p, name }));
  const group = groupOf(species?.taxonClass ?? null);
  const sensitive = !!species && app.isSensitive(scientificName, species.sensitive);
  const region = view.region ? data.regions.find((r) => r.key === view.region)?.name : null;
  // The region's tier named in full ("Uncommon in British Columbia"), then the worldwide one (U2).
  const pills = [
    ...kindPills(t, species?.kind),
    ...tierPills(
      t,
      {
        localTier: data.localTier?.tier ?? null,
        localTierReason: data.localTier?.reason,
        worldTier: species?.tier ?? null,
        worldTierReason: species?.tierReason,
      },
      region ?? null,
    ).map((p) => (region ? { text: p.label, label: p.label } : p)),
  ];
  // The card photo leads, as the hub's square of it; the others follow by rating.
  const cover =
    species?.coverPhotoId && photos.some((p) => p.photoId === species.coverPhotoId) ? species.coverPhotoId : null;
  const heroIds = photos.length
    ? [...new Set([...(cover ? [cover] : []), ...photos.map((p) => p.photoId)])].slice(0, 5)
    : [referenceId(scientificName), ...references.ids];
  // One quiet line for what the photos say; the dates collapse to one for a single day.
  const [first, last] = [facts.firstPhotographed, facts.lastSeen].map((d) => (d ? dateText(t, d) : null));
  const summary = facts.photos
    ? [
        t("species.photoCountShort", { n: facts.photos }),
        ...(first && first === last
          ? [first]
          : [first && t("species.firstOn", { date: first }), last && t("species.latestOn", { date: last })]),
      ]
        .filter(Boolean)
        .join("  ·  ")
    : null;
  const status = [
    ...(species?.status === "seen" ? [t("species.statusSeen")] : []),
    ...(mark?.isTarget ? [t("species.target")] : []),
    ...(mark?.needsBetterPhoto ? [t("species.needsBetter")] : []),
  ];
  const long = (about?.description?.length ?? 0) > 360;
  const aboutCollapsed = app.settings.aboutCollapsed;
  const chartLabel = about?.regionName ? t("species.byWeekIn", { region: about.regionName }) : t("species.byWeek");
  const openHero = (p: string) => {
    const i = all.findIndex((x) => x.photoId === p);
    nav.navigate(
      "Viewer",
      i >= 0 ? { ids: all.map((x) => x.photoId), index: i } : { ids: heroIds, index: heroIds.indexOf(p) },
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <PhotoGrid
        photos={shaped}
        underBar
        onOpen={(index) => nav.navigate("Viewer", { ids: all.map((x) => x.photoId), index })}
        header={
          <View>
            <View>
              <HeroPager
                ids={heroIds}
                height={HERO}
                onOpen={openHero}
                focus={photos.length ? undefined : references.focus}
                species={cover ? { name: scientificName, cover, crop: species?.cardCrop ?? null } : undefined}
                groupIcon={group.id as IconName}
                groupColor={colors[group.color]}
              />
              {species?.coverClip && species.coverClipSound ? <CoverSoundButton loopKey={species.coverClip} /> : null}
            </View>
            {credit ? (
              <Text style={{ color: colors.muted, fontSize: type.footnote.size, paddingHorizontal: 20, paddingTop: 6 }}>
                {t("species.referenceCredit", { credit })}
              </Text>
            ) : null}
            <View style={{ paddingHorizontal: 20, paddingTop: 18 }}>
              <Text
                accessibilityRole="header"
                style={{ color: colors.ink, fontSize: type["title-1"].size, fontWeight: "700" }}
              >
                {name}
              </Text>
              {species?.commonName ? (
                <Text style={{ color: colors.muted, fontSize: type.body.size, fontStyle: "italic", marginTop: 2 }}>
                  {scientificName}
                </Text>
              ) : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10, alignItems: "center" }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 6,
                    backgroundColor: colors.fill,
                  }}
                >
                  <Icon name={group.id as IconName} size={13} color={colors[group.color]} weight="semibold" />
                  <Text
                    style={{
                      color: colors[group.color],
                      fontSize: type.micro.size,
                      fontWeight: "600",
                      letterSpacing: 0.2,
                      textTransform: "uppercase",
                    }}
                  >
                    {t(group.label)}
                  </Text>
                </View>
                {pills.map((p) => (
                  <TierLabel key={p.text} pill={p} />
                ))}
                {status.map((label) => (
                  <View
                    key={label}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor: colors.accentTint,
                    }}
                  >
                    <Text
                      style={{ color: colors.link, fontSize: type.micro.size, fontWeight: "600", letterSpacing: 0.2 }}
                    >
                      {label.toUpperCase()}
                    </Text>
                  </View>
                ))}
              </View>
            </View>

            {summary ? (
              <Text
                style={{ color: colors.muted, fontSize: type.subheadline.size, paddingHorizontal: 20, paddingTop: 12 }}
              >
                {summary}
              </Text>
            ) : null}
            {sensitive ? (
              <View style={{ paddingHorizontal: 20, paddingTop: 10 }}>
                <Note text={t("species.locationHidden")} />
              </View>
            ) : null}

            {/* The description and the weekly chart fold together under one header; the choice holds for every species. */}
            {about?.description || about?.weeklyFrequency ? (
              <SectionHeader
                title={t("species.about")}
                collapsed={aboutCollapsed}
                onToggle={() => void app.updateSettings({ aboutCollapsed: !aboutCollapsed })}
              />
            ) : null}
            {about?.description && !aboutCollapsed ? (
              <View style={{ paddingHorizontal: 20, gap: 6 }}>
                <Text
                  numberOfLines={long && !more ? 6 : undefined}
                  style={{ color: colors.ink, fontSize: type.callout.size, lineHeight: 22 }}
                >
                  {about.description}
                </Text>
                {long ? (
                  <View style={{ alignItems: "flex-start", marginLeft: -12 }}>
                    <Button
                      variant="plain"
                      compact
                      label={t(more ? "species.less" : "species.more")}
                      onPress={() => setMore((m) => !m)}
                    />
                  </View>
                ) : null}
                {about.descriptionCredit ? (
                  <Text style={{ color: colors.muted, fontSize: type.footnote.size }}>{about.descriptionCredit}</Text>
                ) : null}
              </View>
            ) : null}
            {about?.weeklyFrequency && !aboutCollapsed ? (
              <View style={{ paddingHorizontal: 20, paddingTop: about.description ? 20 : 0, gap: 8 }}>
                <Text style={{ color: colors.muted, fontSize: type.footnote.size, fontWeight: "600" }}>
                  {chartLabel}
                </Text>
                <SeasonChart weeks={about.weeklyFrequency} label={chartLabel} />
              </View>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 20,
                paddingTop: 24,
                paddingBottom: 10,
              }}
            >
              <Text
                accessibilityRole="header"
                style={{ flex: 1, color: colors.ink, fontSize: type["title-3"].size, fontWeight: "700" }}
              >
                {t("species.yourPhotosCount", { n: all.length })}
              </Text>
              {all.length > 1 ? (
                <Button
                  variant="plain"
                  compact
                  label={t(SORT_LABEL[sort])}
                  onPress={() =>
                    showActions(
                      t("species.sortPhotos"),
                      t("common.cancel"),
                      SORTS.map((v) => ({ label: t(SORT_LABEL[v]), onPress: () => setSort(v) })),
                    )
                  }
                />
              ) : null}
            </View>
            {all.length === 0 ? (
              <View style={{ paddingHorizontal: 20 }}>
                <Note text={t("species.noPhotos")} />
              </View>
            ) : null}
          </View>
        }
      />
    </View>
  );
}
