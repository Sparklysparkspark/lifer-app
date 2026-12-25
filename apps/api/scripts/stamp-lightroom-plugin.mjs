// Stamps a copy of the Lightroom plugin folder for one build, in place, for the release zips.
// Usage: node --experimental-strip-types apps/api/scripts/stamp-lightroom-plugin.mjs <plugin dir> <lifer|beaver>
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stampPlugin } from "../src/integrations/lightroom/stamp.ts";

const [dir, build] = process.argv.slice(2);
if (!dir || (build !== "lifer" && build !== "beaver")) {
  console.error("Usage: stamp-lightroom-plugin.mjs <plugin dir> <lifer|beaver>");
  process.exit(1);
}
const info = path.join(dir, "Info.lua");
const name = path.join(dir, "AppName.lua");
const stamped = stampPlugin(readFileSync(info, "utf8"), readFileSync(name, "utf8"), build);
writeFileSync(info, stamped.info);
writeFileSync(name, stamped.appName);
