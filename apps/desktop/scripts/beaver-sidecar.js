// Beaver's Node sidecar is the same Node under its own name, so the two .debs never both own
// /usr/bin/lifer-node. Run before any Beaver build or dev run.
import { copyFileSync, readdirSync } from "node:fs";
import path from "node:path";

const binaries = path.join(import.meta.dirname, "..", "src-tauri", "binaries");
for (const file of readdirSync(binaries).filter((f) => f.startsWith("lifer-node-")))
  copyFileSync(path.join(binaries, file), path.join(binaries, file.replace("lifer-node-", "beaver-node-")));
