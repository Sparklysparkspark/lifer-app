import { Alert, Text, View } from "react-native";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useApp, useIdStatus, useLocal, useSmartStatus } from "../app/AppContext";
import type { IdStatus } from "../identify/offlineId";
import { spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { hubLabelKey } from "../connection/pair";
import { formatBytes, syncLine } from "../format/format";
import { sizeText } from "../format/sizeText";
import { usage } from "../media/cache";
import type { SmartStatus } from "../search/smartSearch";
import { photoCount } from "../store/library";
import { useNav } from "../navigation/types";
import { NO_CAP, THUMB_CAPS, type AppearancePref } from "../store/settings";
import { GroupFooter, GroupHeader, InsetGroup, ListRow, ProgressBar, Screen, StepSliderRow, SwitchRow } from "../ui";
import { NAME_ORDER_LABEL, SHOWCASE_SCOPE_LABEL, SHOWCASE_SIZE_LABEL } from "../labels";

const APPEARANCES: { id: AppearancePref; label: string }[] = [
  { id: "system", label: "settings.appearanceSystem" },
  { id: "light", label: "settings.appearanceLight" },
  { id: "dark", label: "settings.appearanceDark" },
  { id: "sunlight", label: "settings.appearanceSunlight" },
];

/** One plain line for what smart search offline is doing. */
function smartLine(t: TFunction, s: SmartStatus, size: string): string {
  const percent = s.total > 0 ? Math.floor((100 * s.done) / s.total) : 0;
  switch (s.phase) {
    case "ready":
      return t("settings.smartReady", { size });
    case "downloading":
      return t("settings.smartDownloading", { percent });
    case "syncing":
      return t("settings.smartSyncing", { count: s.done });
    case "waiting":
      return t("settings.smartWaiting");
    case "unavailable":
      return t("settings.smartUnavailable");
    case "error":
      return t("settings.smartError");
    case "off":
      return t("settings.smartOff");
    default:
      return t("settings.smartIdle");
  }
}

/** "128 of 310 MB": the done part in the total's unit. */
function partOf(t: TFunction, done: number, total: number): { done: string; total: string } {
  const whole = formatBytes(total);
  const scale = 1024 ** ["B", "KB", "MB", "GB"].indexOf(whole.unit);
  return { done: String(Math.floor(done / scale)), total: sizeText(t, total) };
}

/** One plain line for what offline identification is doing. */
function idLine(t: TFunction, s: IdStatus): string {
  switch (s.phase) {
    case "unsupported":
      return t("settings.idUnsupported");
    case "off":
      return t("identify.offerLine");
    case "ready":
      return t("settings.idReady", { size: sizeText(t, s.modelBytes) });
    case "downloading":
      return t("settings.idDownloading", partOf(t, s.done, s.total));
    case "syncing":
      return t("settings.idSyncing", { done: s.done.toLocaleString(), total: s.total.toLocaleString() });
    case "waiting":
      return t("settings.smartWaiting");
    case "unavailable":
      return t("settings.idUnavailable");
    case "error":
      return t("settings.smartError");
    default:
      return t("settings.smartIdle");
  }
}

/** The first row of the card: its title and status, with the progress bar while it downloads. */
function IdStatusRow({ status }: { status: IdStatus }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const busy = (status.phase === "downloading" || status.phase === "syncing") && status.total > 0;
  return (
    <View style={{ paddingHorizontal: spacing.item, paddingVertical: 10, gap: 4 }} accessible>
      <Text style={{ color: colors.ink, fontSize: type.body.size }}>{t("settings.idTitle")}</Text>
      <Text style={{ color: colors.muted, fontSize: type.subheadline.size }}>{idLine(t, status)}</Text>
      {busy ? (
        <View style={{ paddingTop: 8, paddingBottom: 2 }}>
          <ProgressBar fraction={status.done / status.total} label={idLine(t, status)} />
        </View>
      ) : null}
    </View>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Settings as a native grouped list: label left, control right. Technical words stay under Connection, Advanced. */
export function SettingsScreen() {
  const { t } = useTranslation();
  const app = useApp();
  const nav = useNav();
  const smart = useSmartStatus();
  const { data } = useLocal(async (db) => ({
    usage: await usage(db),
    showcase: await app.media.showcaseStatus(),
    photos: await photoCount(db),
  }));
  const bytes = (n: number) => sizeText(t, n);
  const capText = (n: number) => (n === NO_CAP ? t("settings.noLimit") : bytes(n));
  const hub = app.paired ? t(hubLabelKey(app.paired.hub.kind)) : "";
  const line = syncLine({
    syncing: app.sync.syncing,
    lastSyncAt: app.sync.lastSyncAt,
    waiting: app.sync.waiting,
    now: new Date(),
    reachable: app.sync.reachable,
    desktop: app.paired?.hub.kind === "desktop",
  });
  const { key, ...values } = line;

  const confirmDisconnect = () =>
    Alert.alert(t("pair.disconnectTitle", { hub }), t("pair.disconnectMessage"), [
      { text: t("pair.cancel"), style: "cancel" },
      { text: t("pair.disconnectConfirm"), style: "destructive", onPress: () => void app.disconnect() },
    ]);
  const confirmClear = (what: "thumbs" | "showcase") =>
    Alert.alert(
      t(what === "thumbs" ? "settings.clearCacheTitle" : "settings.clearShowcaseTitle"),
      t("settings.clearBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("settings.clear"), style: "destructive", onPress: () => void app.media.clear(what).then(app.bump) },
      ],
    );

  const confirmRemoveSmart = () =>
    Alert.alert(t("settings.smartRemoveTitle"), t("settings.smartRemoveBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("settings.smartRemoveConfirm"),
        style: "destructive",
        onPress: () =>
          void app
            .updateSettings({ smartSearch: false })
            .then(() => app.smart.remove())
            .then(app.bump),
      },
    ]);
  const startSmart = () =>
    void app
      .updateSettings({ smartSearch: true })
      .then(() => app.smart.refresh())
      .then(app.bump);
  const smartKept = smart.modelBytes > 0 || smart.vectors > 0;

  const id = useIdStatus();
  const idOn = app.settings.offlineId && id.phase !== "unsupported";
  const idBusy = idOn && (id.phase === "downloading" || (id.phase === "waiting" && id.modelBytes === 0));
  const stopId = () =>
    void app
      .updateSettings({ offlineId: false, offlineIdChosen: true })
      .then(() => app.offlineId.remove())
      .then(app.bump);
  const confirmRemoveId = () =>
    Alert.alert(t("settings.idRemoveTitle"), t("settings.idRemoveBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("settings.smartRemoveConfirm"), style: "destructive", onPress: stopId },
    ]);
  const startId = () =>
    void app
      .updateSettings({ offlineId: true, offlineIdChosen: true })
      .then(() => app.offlineId.refresh())
      .then(app.bump);

  return (
    <Screen padded={false}>
      <GroupHeader text={t("settings.connection")} />
      <InsetGroup>
        {app.paired ? (
          <>
            <ListRow
              title={t("pair.connected", { hub })}
              subtitle={app.sync.keyRefused ? t("sync.keyRefused") : app.mode === "paired" ? t(key, values) : undefined}
              chevron={false}
            />
            <ListRow
              title={t("settings.syncNow")}
              onPress={() => void app.sync.run()}
              chevron={false}
              hint={app.sync.syncing ? t("sync.syncing") : undefined}
            />
            <ListRow
              title={t("account.connectAgain")}
              subtitle={t("settings.connectAgainHint")}
              onPress={() => nav.navigate("Connect")}
            />
            <ListRow title={t("pair.disconnect")} destructive onPress={confirmDisconnect} chevron={false} />
          </>
        ) : (
          <>
            <ListRow title={t("settings.notConnected")} chevron={false} />
            <ListRow title={t("welcome.connect")} onPress={() => nav.navigate("Connect")} />
          </>
        )}
      </InsetGroup>
      {app.paired ? (
        <>
          <GroupHeader text={t("settings.advanced")} />
          <InsetGroup>
            <ListRow title={t("settings.address")} value={hostOf(app.paired.hub.baseUrl)} />
            <ListRow title={t("settings.fingerprint")} value={`${(app.paired.hub.certSha256 ?? "").slice(0, 16)}...`} />
          </InsetGroup>
        </>
      ) : null}

      <GroupHeader text={t("settings.appearance")} />
      <InsetGroup>
        {APPEARANCES.map((a) => (
          <ListRow
            key={a.id}
            title={t(a.label)}
            selected={app.settings.appearance === a.id}
            onPress={() => void app.updateSettings({ appearance: a.id })}
          />
        ))}
      </InsetGroup>

      <GroupHeader text={t("settings.names")} />
      <InsetGroup>
        {(["common", "scientific"] as const).map((o) => (
          <ListRow
            key={o}
            title={t(NAME_ORDER_LABEL[o])}
            selected={app.settings.nameOrder === o}
            onPress={() => void app.updateSettings({ nameOrder: o })}
          />
        ))}
      </InsetGroup>

      {app.paired || smartKept ? (
        <>
          <GroupHeader text={t("settings.smartSearch")} />
          <InsetGroup>
            <ListRow
              title={t("settings.smartSearch")}
              subtitle={smartLine(t, smart, bytes(smart.modelBytes + (smart.vectors + smart.backgrounds) * 1536))}
              chevron={false}
            />
            {app.settings.smartSearch ? (
              <ListRow title={t("settings.smartRemove")} destructive onPress={confirmRemoveSmart} chevron={false} />
            ) : app.paired ? (
              <ListRow title={t("settings.smartDownload")} onPress={startSmart} chevron={false} />
            ) : null}
          </InsetGroup>
        </>
      ) : (data?.photos ?? 0) > 0 ? (
        <>
          <GroupHeader text={t("settings.smartSearch")} />
          <InsetGroup>
            <ListRow title={t("settings.smartSearch")} subtitle={t("settings.smartPhoneOnly")} chevron={false} />
          </InsetGroup>
        </>
      ) : null}

      {app.paired || id.modelBytes > 0 ? (
        <>
          <GroupHeader text={t("settings.idTitle")} />
          <InsetGroup>
            <IdStatusRow status={id} />
            {idOn && id.species > 0 && !idBusy ? (
              <ListRow
                title={t("settings.idSpecies")}
                subtitle={t("settings.idSpeciesLine", { size: sizeText(t, id.refBytes), count: id.species })}
                chevron={false}
              />
            ) : null}
            {id.phase !== "unsupported" ? (
              <SwitchRow
                label={t("settings.idWifiOnly")}
                value={app.settings.offlineIdWifiOnly}
                onChange={(v) => void app.updateSettings({ offlineIdWifiOnly: v }).then(() => app.offlineId.refresh())}
              />
            ) : null}
            {idOn ? (
              idBusy ? (
                <ListRow title={t("settings.idCancel")} destructive onPress={stopId} chevron={false} />
              ) : (
                <ListRow title={t("settings.idRemove")} destructive onPress={confirmRemoveId} chevron={false} />
              )
            ) : app.paired && id.phase !== "unsupported" ? (
              <ListRow title={t("settings.idDownload")} link onPress={startId} chevron={false} />
            ) : null}
          </InsetGroup>
          {idOn ? <GroupFooter text={t(idBusy ? "settings.idFooterDownloading" : "settings.idFooterReady")} /> : null}
        </>
      ) : null}

      <GroupHeader text={t("settings.photosOnPhone")} />
      <InsetGroup>
        <ListRow
          title={t("settings.photoCache")}
          subtitle={t("settings.cacheUsed", { used: bytes(data?.usage.thumb ?? 0) })}
          chevron={false}
        />
        <ListRow title={t("settings.clearCache")} destructive onPress={() => confirmClear("thumbs")} chevron={false} />
        <SwitchRow
          label={t("settings.wifiOnly")}
          hint={t("settings.wifiOnlyHint")}
          value={app.settings.wifiOnly}
          onChange={(v) => void app.updateSettings({ wifiOnly: v })}
        />
      </InsetGroup>
      <InsetGroup>
        <StepSliderRow
          label={t("settings.cacheSize")}
          steps={THUMB_CAPS}
          value={app.settings.thumbCapBytes as (typeof THUMB_CAPS)[number]}
          format={capText}
          onChange={(c) => void app.updateSettings({ thumbCapBytes: c })}
        />
      </InsetGroup>

      <GroupHeader text={t("settings.showcase")} />
      <InsetGroup>
        <ListRow
          title={t("settings.showcase")}
          subtitle={t("settings.showcaseUsed", {
            used: bytes(data?.usage.phone ?? 0),
            count: data?.showcase.missing ?? 0,
          })}
          chevron={false}
        />
        <ListRow
          title={t("settings.showcaseSize")}
          value={t(SHOWCASE_SIZE_LABEL[app.settings.showcaseSize])}
          onPress={() => nav.navigate("ShowcaseChoice", { choice: "size" })}
        />
        <ListRow
          title={t("settings.showcaseScope")}
          value={t(SHOWCASE_SCOPE_LABEL[app.settings.showcaseScope])}
          onPress={() => nav.navigate("ShowcaseChoice", { choice: "scope" })}
        />
        <ListRow
          title={t("settings.clearShowcase")}
          destructive
          onPress={() => confirmClear("showcase")}
          chevron={false}
        />
      </InsetGroup>
      <GroupFooter text={t("settings.showcaseHint")} />

      <GroupHeader text={t("settings.about")} />
      <View>
        <GroupFooter text={t("settings.privacy")} />
      </View>
    </Screen>
  );
}
