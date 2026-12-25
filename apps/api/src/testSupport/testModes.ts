// The mode set this run's test accounts take (LIFER_TEST_MODES, default Wildlife alone).
import { describe, it } from "vitest";

export const testModes = (process.env.LIFER_TEST_MODES?.trim() || "wildlife").split(",").map((m) => m.trim());

/** True when test accounts have Wildlife on. */
export const wildlifeOn = testModes.includes("wildlife");

/** True when Wildlife is the only mode on, Lifer's own setup. */
export const wildlifeAlone = testModes.length === 1 && wildlifeOn;

/** For tests that assume Wildlife alone: skipped, by name, in any other set. */
export const itWildlifeAlone: ReturnType<typeof it.skipIf> = it.skipIf(!wildlifeAlone);

/** For tests that only hold with Wildlife on: skipped, by name, in a set without it. */
export const describeWildlife: ReturnType<typeof describe.skipIf> = describe.skipIf(!wildlifeOn);
export const itWildlife: ReturnType<typeof it.skipIf> = it.skipIf(!wildlifeOn);

/** For tests of a layout Sports would change (its default files by event): skipped, by name, with Sports on. */
export const itWithoutSports: ReturnType<typeof it.skipIf> = it.skipIf(testModes.includes("sports"));
