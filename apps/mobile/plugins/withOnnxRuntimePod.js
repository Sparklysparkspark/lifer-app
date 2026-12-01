// The onnxruntime-c pod downloads from download.onnxruntime.ai, which Microsoft retired in November
// 2026 (bad certificate, then 404 for every version). Microsoft's signed NuGet package of the same
// version carries the identical iOS framework, so this fetches that, checks it against the hash
// nuget.org publishes, and gives CocoaPods a local onnxruntime-c pod at the JS package's version
// (the package's own pod takes any version, which would mismatch the JS binding).
/* eslint-disable @typescript-eslint/no-require-imports -- Expo loads config plugins as CommonJS */
const { withDangerousMod } = require("expo/config-plugins");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// SHA-512 (base64) of Microsoft.ML.OnnxRuntime.<version>.nupkg, from nuget.org's catalog entry.
const NUPKG_SHA512 = {
  "1.24.3": "brjMic9KUW3XnGlHlDfc2M6RMqUI3Ykzp6pugj+LeidN08GyWPqXUGgSyRk4UdJ6tEMy9+i0AlHqVwNNkdCynA==",
};

function vendorPod(dir, version) {
  if (fs.existsSync(path.join(dir, "onnxruntime.xcframework"))) return;
  const expected = NUPKG_SHA512[version];
  if (!expected) throw new Error(`No NuGet hash for onnxruntime ${version}: add it to plugins/withOnnxRuntimePod.js`);
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "lifer-ort-"));
  try {
    const nupkg = path.join(tmp, "ort.nupkg");
    const url = `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/${version}/microsoft.ml.onnxruntime.${version}.nupkg`;
    execFileSync("curl", ["-fsSL", "--retry", "3", "-o", nupkg, url], { stdio: "inherit" });
    const actual = crypto.createHash("sha512").update(fs.readFileSync(nupkg)).digest("base64");
    if (actual !== expected) throw new Error(`onnxruntime ${version} from NuGet doesn't match its published hash`);
    execFileSync("unzip", ["-q", nupkg, "runtimes/ios/native/onnxruntime.xcframework.zip", "LICENSE", "-d", tmp]);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("unzip", ["-q", path.join(tmp, "runtimes/ios/native/onnxruntime.xcframework.zip"), "-d", dir]);
    fs.copyFileSync(path.join(tmp, "LICENSE"), path.join(dir, "LICENSE"));
    // The pod archive's Headers/ held the framework's own headers.
    const headers = path.join(dir, "onnxruntime.xcframework/ios-arm64/onnxruntime.framework/Headers");
    fs.cpSync(headers, path.join(dir, "Headers"), { recursive: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = (config) =>
  withDangerousMod(config, [
    "ios",
    (c) => {
      const { version } = require(
        require.resolve("onnxruntime-react-native/package.json", { paths: [c.modRequest.projectRoot] }),
      );
      const ios = c.modRequest.platformProjectRoot;
      const dir = path.join(ios, "vendor/onnxruntime-c");
      vendorPod(dir, version);
      // The trunk podspec for this version, minus its dead download source.
      const spec = {
        name: "onnxruntime-c",
        version,
        authors: { "ONNX Runtime": "onnxruntime@microsoft.com" },
        license: { type: "MIT", file: "LICENSE" },
        homepage: "https://onnxruntime.ai",
        source: { http: `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/${version}` },
        summary: "ONNX Runtime C/C++ Pod",
        platforms: { ios: "15.1" },
        vendored_frameworks: "onnxruntime.xcframework",
        static_framework: true,
        weak_frameworks: ["CoreML"],
        source_files: "Headers/*.h",
        preserve_paths: ["LICENSE"],
        libraries: "c++",
        pod_target_xcconfig: { OTHER_CPLUSPLUSFLAGS: "-fvisibility=hidden -fvisibility-inlines-hidden" },
      };
      fs.writeFileSync(path.join(dir, "onnxruntime-c.podspec.json"), JSON.stringify(spec, null, 2));
      const podfile = path.join(ios, "Podfile");
      const pods = fs.readFileSync(podfile, "utf8");
      if (!pods.includes("pod 'onnxruntime-c'"))
        fs.writeFileSync(
          podfile,
          pods.replace(
            "  use_expo_modules!\n",
            "  use_expo_modules!\n  pod 'onnxruntime-c', :path => 'vendor/onnxruntime-c'\n",
          ),
        );
      return c;
    },
  ]);
