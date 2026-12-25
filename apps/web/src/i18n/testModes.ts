// The mode set this run's accounts take (LIFER_TEST_MODES; CI runs wildlife, wildlife,general,
// general and general,sports). Tests that set modes themselves are unchanged.
import { MODES, type Mode } from "@lifer/shared";
import { describe, it } from "vitest";

const raw = process.env.LIFER_TEST_MODES?.trim();
export const testModes = (raw || "wildlife").split(",").map((m) => m.trim()) as Mode[];
const bad = testModes.find((m) => !MODES.includes(m));
if (bad) throw new Error(`LIFER_TEST_MODES has an unknown mode: ${bad}`);

/** True when the run's accounts have Wildlife on. */
export const wildlifeOn = testModes.includes("wildlife");

/** For tests that assume Lifer's own setup, Wildlife alone. */
export const itWildlifeAlone: ReturnType<typeof it.skipIf> = it.skipIf(testModes.join() !== "wildlife");

/** For tests that only hold with Wildlife on: skipped, by name, in a set without it. */
export const describeWildlife: ReturnType<typeof describe.skipIf> = describe.skipIf(!wildlifeOn);
export const itWildlife: ReturnType<typeof it.skipIf> = it.skipIf(!wildlifeOn);
