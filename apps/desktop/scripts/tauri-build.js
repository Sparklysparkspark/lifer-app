// Wraps `tauri build`, reading extra args from TAURI_BUILD_ARGS in Node, since cmd.exe on the
// Windows runner doesn't expand $VAR in package.json scripts. LIFER_TARGET_TRIPLE (see
// target.js) adds --target, so the Rust build and the sidecar name match the other steps.
import { spawnSync } from "node:child_process";
import { copyFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { target } from "./target.js";

const extraArgs = (process.env.TAURI_BUILD_ARGS ?? "").split(" ").filter(Boolean);
if (target.triple) extraArgs.push("--target", target.triple);
// --beaver: the Beaver build, Lifer's code under its own name, identifier and update feed.
// Beaver's Node sidecar is the same Node under its own name, so the two .debs never both own
// /usr/bin/lifer-node.
if (process.argv.includes("--beaver")) {
  extraArgs.push("--config", "src-tauri/tauri.beaver.conf.json", "--features", "beaver");
  const binaries = path.join(import.meta.dirname, "..", "src-tauri", "binaries");
  for (const file of readdirSync(binaries).filter((f) => f.startsWith("lifer-node-")))
    copyFileSync(path.join(binaries, file), path.join(binaries, file.replace("lifer-node-", "beaver-node-")));
}
const result = spawnSync("npx", ["tauri", "build", ...extraArgs], { stdio: "inherit", shell: true });
process.exit(result.status ?? 1);
