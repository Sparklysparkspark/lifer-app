import { strykerConfig } from "../../stryker.shared.mjs";

export default strykerConfig({
  name: "api-integration",
  integration: true,
  // Not src/captures/routes.ts: its mutants each rerun most of the integration suite, about nine
  // hours in all, past the job's two-hour limit.
  mutate: ["src/settings/storageMove.ts", "src/offlinePacks/apply.ts"],
});
