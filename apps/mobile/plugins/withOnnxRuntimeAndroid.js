// onnxruntime-react-native's Android build script calls Gradle's VersionNumber, which Gradle 9
// removed, so the project no longer evaluates; the call only guards React Native before 0.71. It
// also asks Maven for "latest.integration", so the Android engine would drift from the JS binding
// and the iOS framework. This rewrites both in the package's script at prebuild: the guard goes and
// the engine is pinned to the JS package's own version. Idempotent.
/* eslint-disable @typescript-eslint/no-require-imports -- Expo loads config plugins as CommonJS */
const { withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

function patch(gradlePath, version) {
  let text = fs.readFileSync(gradlePath, "utf8");
  const before = text;
  text = text.replace(
    /\n\s*if \(VersionNumber\.parse\(REACT_NATIVE_VERSION\) < VersionNumber\.parse\("0\.71"\)\) \{[\s\S]*?\n\s*\}\n/,
    "\n",
  );
  text = text.replace(
    /(com\.microsoft\.onnxruntime:onnxruntime-android(?:-qnn)?):latest\.integration/g,
    `$1:${version}`,
  );
  text = text.replace(
    /com\.microsoft\.onnxruntime:onnxruntime-extensions-android:latest\.integration/g,
    `com.microsoft.onnxruntime:onnxruntime-extensions-android:${version}`,
  );
  if (text.includes("VersionNumber"))
    throw new Error("onnxruntime-react-native's build.gradle changed: update this plugin");
  if (text !== before) fs.writeFileSync(gradlePath, text);
}

module.exports = function withOnnxRuntimeAndroid(config) {
  return withDangerousMod(config, [
    "android",
    (cfg) => {
      const pkg = path.dirname(
        require.resolve("onnxruntime-react-native/package.json", { paths: [cfg.modRequest.projectRoot] }),
      );
      const { version } = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
      patch(path.join(pkg, "android", "build.gradle"), version);
      return cfg;
    },
  ]);
};
