// Android draws the status bar icons white until a screen sets them, so the window shown while
// Lifer starts had white icons on a light page. The app theme now picks dark icons by day and light ones by
// night, matching the page before the first screen takes over.
/* eslint-disable @typescript-eslint/no-require-imports -- Expo loads config plugins as CommonJS */
const { withAndroidStyles, withDangerousMod, AndroidConfig } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const BOOL = "lifer_light_bars";

function writeBool(res, folder, value) {
  const dir = path.join(res, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${BOOL}.xml`),
    `<resources>\n  <bool name="${BOOL}">${value}</bool>\n</resources>\n`,
  );
}

module.exports = function withAndroidSystemBars(config) {
  config = withDangerousMod(config, [
    "android",
    (c) => {
      const res = path.join(c.modRequest.platformProjectRoot, "app/src/main/res");
      writeBool(res, "values", true);
      writeBool(res, "values-night", false);
      return c;
    },
  ]);
  return withAndroidStyles(config, (c) => {
    const theme = AndroidConfig.Styles.getAppThemeGroup();
    c.modResults = AndroidConfig.Styles.assignStylesValue(c.modResults, {
      add: true,
      parent: theme,
      name: "android:windowLightStatusBar",
      value: `@bool/${BOOL}`,
    });
    return c;
  });
};
