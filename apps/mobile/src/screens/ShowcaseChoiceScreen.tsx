import { useTranslation } from "react-i18next";
import { useApp, useLocal } from "../app/AppContext";
import { sizeText } from "../format/sizeText";
import { SHOWCASE_SCOPE_LABEL, SHOWCASE_SIZE_DETAIL, SHOWCASE_SIZE_LABEL } from "../labels";
import type { RootParams } from "../navigation/types";
import type { ShowcaseScope, ShowcaseSize } from "../store/settings";
import { GroupFooter, InsetGroup, ListRow, Screen } from "../ui";

const SIZES: ShowcaseSize[] = ["screen", "large", "full"];
const SCOPES: ShowcaseScope[] = ["featured", "best", "all"];

/** Settings, Showcase: a native choice list for the photo size or which photos it keeps, each with its estimate. */
export function ShowcaseChoiceScreen({ route }: { route: { params: RootParams["ShowcaseChoice"] } }) {
  const { t } = useTranslation();
  const app = useApp();
  const { choice } = route.params;
  const { showcaseScope, showcaseSize, wifiOnly } = app.settings;
  const { data } = useLocal(() => app.media.showcaseEstimates());
  const total = (scope: ShowcaseScope, size: ShowcaseSize) => (data ? data.counts[scope] * data.perPhoto[size] : null);
  // An estimate, so a choice larger than the free space is flagged and still allowed.
  const detail = (base: string, bytes: number | null) =>
    bytes !== null && data?.free != null && bytes > data.free ? `${base}\n${t("settings.showcaseNoRoom")}` : base;
  const about = (bytes: number | null) =>
    bytes === null ? undefined : t("settings.showcaseAbout", { size: sizeText(t, bytes) });
  const refill = () => {
    app.bump();
    void app.media.fillShowcase().then(app.bump);
  };

  if (choice === "size")
    return (
      <Screen padded={false}>
        <InsetGroup>
          {SIZES.map((size) => (
            <ListRow
              key={size}
              title={t(SHOWCASE_SIZE_LABEL[size])}
              subtitle={detail(t(SHOWCASE_SIZE_DETAIL[size]), total(showcaseScope, size))}
              value={about(total(showcaseScope, size))}
              selected={showcaseSize === size}
              onPress={() => void app.updateSettings({ showcaseSize: size }).then(refill)}
            />
          ))}
        </InsetGroup>
        <GroupFooter
          text={[t("settings.showcaseSizeFooter"), wifiOnly ? t("settings.showcaseWifiFooter") : ""]
            .filter(Boolean)
            .join(" ")}
        />
      </Screen>
    );
  return (
    <Screen padded={false}>
      <InsetGroup>
        {SCOPES.map((scope) => (
          <ListRow
            key={scope}
            title={t(SHOWCASE_SCOPE_LABEL[scope])}
            subtitle={
              data
                ? detail(t("settings.scopeCount", { count: data.counts[scope] }), total(scope, showcaseSize))
                : undefined
            }
            value={about(total(scope, showcaseSize))}
            selected={showcaseScope === scope}
            onPress={() =>
              void app
                .updateSettings({ showcaseScope: scope })
                .then(() => app.media.narrowShowcase())
                .then(refill)
            }
          />
        ))}
      </InsetGroup>
      <GroupFooter text={t("settings.showcaseScopeFooter")} />
    </Screen>
  );
}
