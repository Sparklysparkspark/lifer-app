import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import { openInOutcome, orderEditors } from "./useOpenInEditors";

// As the desktop app lists them: Lifer's suggested order, the system default last.
const editors = [
  { id: "lightroom-classic", name: "Lightroom Classic" },
  { id: "darktable", name: "darktable" },
  { id: "photoshop", name: "Photoshop" },
  { id: "system", name: "System default" },
];

describe("orderEditors", () => {
  it("puts the chosen editor first and keeps the rest in order", () => {
    expect(orderEditors(editors, "photoshop").map((e) => e.id)).toEqual([
      "photoshop",
      "lightroom-classic",
      "darktable",
      "system",
    ]);
  });

  it("leads with the first editor found, not the system default, when none is chosen or it is gone", () => {
    expect(orderEditors(editors, null)[0].id).toBe("lightroom-classic");
    expect(orderEditors(editors, "capture-one")[0].id).toBe("lightroom-classic");
  });
});

describe("openInOutcome", () => {
  const t = i18n.t.bind(i18n);

  it("says nothing when every photo opened", () => {
    expect(openInOutcome(t, "Photoshop", { asked: 3, opened: 3, missingDrives: [] })).toBeNull();
  });

  it("names the drive to connect when none could open", () => {
    expect(openInOutcome(t, "Photoshop", { asked: 1, opened: 0, missingDrives: ["Photos SSD"] })).toEqual({
      tone: "error",
      text: 'Connect "Photos SSD" to open this photo.',
    });
  });

  it("says how many opened and why the rest didn't", () => {
    expect(openInOutcome(t, "Photoshop", { asked: 5, opened: 3, missingDrives: ["Photos SSD"] })?.text).toBe(
      'Opened 3 of 5 photos in Photoshop. 2 are on a drive that isn\'t connected: "Photos SSD".',
    );
    expect(openInOutcome(t, "Photoshop", { asked: 4, opened: 3, missingDrives: [] })?.text).toBe(
      "Opened 3 of 4 photos in Photoshop. 1 photo's file couldn't be found.",
    );
  });

  it("says Lifer opens 200 at a time when more were selected", () => {
    expect(openInOutcome(t, "Photoshop", { asked: 250, opened: 200, missingDrives: [] })?.text).toBe(
      "Opened 200 of 250 photos in Photoshop. Lifer opens up to 200 photos at a time.",
    );
  });
});
