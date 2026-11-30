// npm ci, tried up to three times. A package's install script (ffmpeg-static) downloads a binary
// from GitHub, and one failed download shouldn't fail a CI job or a release.
import { spawnSync } from "node:child_process";

for (let attempt = 1; ; attempt++) {
  const result = spawnSync("npm", ["ci"], { stdio: "inherit", shell: process.platform === "win32" });
  if (result.status === 0) process.exit(0);
  if (attempt === 3) process.exit(result.status ?? 1);
  console.log(`::warning::npm ci failed (attempt ${attempt}), retrying in ${attempt * 30} s`);
  await new Promise((resolve) => setTimeout(resolve, attempt * 30_000));
}
