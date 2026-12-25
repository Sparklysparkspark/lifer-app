// Vitest setup: initialise i18n (English) before any test renders a component that calls
// useTranslation, as main.tsx does in the app.
import { afterEach, vi } from "vitest";
import "./index";

// With LIFER_TEST_MODES set, a signed-in account starts with that set (see testModes.ts).
vi.mock("@lifer/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@lifer/shared")>();
  const set = process.env.LIFER_TEST_MODES?.trim();
  if (!set) return shared;
  const modes = set.split(",").map((m) => m.trim()) as import("@lifer/shared").Mode[];
  return { ...shared, defaultModesFor: () => modes };
});

// DOM tests opt in per file with `// @vitest-environment jsdom`; everything else stays on node.
if (typeof document !== "undefined") {
  const { cleanup } = await import("@testing-library/react");
  afterEach(cleanup);
}
