// Release builds block plain HTTP, which a server on the home network uses. Android's network
// security config can't allow address ranges, so this is app-wide; the app itself only builds
// http:// addresses for private hosts (connection/address.ts) and the desktop is always HTTPS.
/* eslint-disable @typescript-eslint/no-require-imports -- Expo loads config plugins as CommonJS */
const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

module.exports = function withAndroidCleartext(config) {
  return withAndroidManifest(config, (c) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults).$["android:usesCleartextTraffic"] = "true";
    return c;
  });
};
