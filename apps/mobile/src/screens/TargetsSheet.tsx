import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { useLocal } from "../app/AppContext";
import { useCollectionView } from "../collection/view";
import { useSheetHeader } from "../navigation/useHeader";
import { useNav } from "../navigation/types";
import { regionTargets } from "../store/browse";
import { listRegions } from "../store/regions";
import { groupOf } from "../theme/groups";
import { useTheme } from "../theme/useTheme";
import { Button, GroupHeader, Icon, InsetGroup, ListRow, Note, Screen, type IconName } from "../ui";

/** Your targets in the region you browse, opened from Trips; See all opens them in the Collection. */
export function TargetsSheet() {
  const { t } = useTranslation();
  const nav = useNav();
  const { colors } = useTheme();
  const { view, update } = useCollectionView();
  useSheetHeader();
  const { data } = useLocal(
    async (db) => {
      const regions = await listRegions(db);
      return {
        yours: await regionTargets(db, view.region ? [view.region] : null, 6),
        region: view.region ? (regions.find((r) => r.key === view.region)?.name ?? null) : null,
        regions: regions.length,
      };
    },
    [view.region],
  );
  const go = (to: () => void) => {
    nav.goBack();
    setTimeout(to, 350);
  };
  if (!data) return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;

  return (
    <Screen padded={false}>
      {/* The sheet's title already says Your targets; the header adds only the region. */}
      {data.region ? (
        <GroupHeader text={t("trips.yourTargetsIn", { region: data.region })} />
      ) : (
        <View style={{ height: 16 }} />
      )}
      {data.yours.length === 0 ? (
        <View style={{ paddingHorizontal: 20 }}>
          <Note text={t(data.regions === 0 ? "trips.nearNoRegions" : "trips.nearNone")} />
        </View>
      ) : (
        <>
          <InsetGroup>
            {data.yours.map((s) => {
              const g = groupOf(s.taxonClass);
              return (
                <ListRow
                  key={s.scientificName}
                  title={s.commonName ?? s.scientificName}
                  subtitle={t(s.seen ? "trips.targetSeen" : "species.target")}
                  leadingSize={52}
                  leading={
                    <View
                      style={{
                        width: 52,
                        height: 52,
                        borderRadius: 10,
                        backgroundColor: colors.placeholder,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon name={g.id as IconName} size={26} color={colors[g.color]} weight="regular" />
                    </View>
                  }
                  onPress={() => go(() => nav.navigate("Species", { scientificName: s.scientificName }))}
                />
              );
            })}
          </InsetGroup>
          <View style={{ paddingHorizontal: 20, paddingTop: 8, alignItems: "flex-start" }}>
            <Button
              variant="plain"
              compact
              label={t("trips.seeAll")}
              onPress={() =>
                go(() => {
                  update({ show: "targets" });
                  nav.navigate("Tabs", { screen: "Collection" });
                })
              }
            />
          </View>
        </>
      )}
    </Screen>
  );
}
