import { describe, expect, it, jest } from "@jest/globals";
import "@testing-library/react-native/matchers";
import { fireEvent, screen } from "@testing-library/react-native";
import * as Camera from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import type { SpeciesSuggestion } from "@lifer/shared";
import { loadChecks } from "../identify/checks";
import type { Identification } from "../identify/offlineId";
import { getMark } from "../store/marks";
import { setMeta } from "../store/meta";
import { loadSettings } from "../store/settings";
import { barItem, harness, nav, renderApp, typeInSearch } from "../testing/harness";
import { seedLife } from "../testing/seed";
import { IdentifyScreen, verdictKey } from "./IdentifyScreen";
import { IdentifyResultSheet } from "./IdentifyResultSheet";

const takePicture = () => (jest.requireMock("expo-camera") as { __takePictureAsync: jest.Mock }).__takePictureAsync;
const lastOptions = () => nav().setOptions.mock.calls.at(-1)?.[0] as { headerShown?: boolean } | undefined;

/** Opens the name search from the camera. */
async function openSearch() {
  await fireEvent.press(await screen.findByRole("button", { name: /^Search names and recent checks/ }));
  await screen.findByText(/Is this a lifer\?/);
}

describe("IdentifyScreen", () => {
  it("opens on the camera, shutter first, with the library and search beside it", async () => {
    const h = await harness({ mode: "standalone" });
    await renderApp(<IdentifyScreen />, h);
    expect(await screen.findByLabelText("Camera")).toBeOnTheScreen();
    expect(lastOptions()?.headerShown).toBe(false);
    expect(screen.getByRole("button", { name: "Take photo" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Choose photo" })).toBeOnTheScreen();
    await openSearch();
    expect(lastOptions()?.headerShown).toBe(true);
    expect(screen.queryByLabelText("Camera")).toBeNull();
  });

  it("the shutter takes a full-quality photo with EXIF and shows it; Take photo goes back to the camera", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<IdentifyScreen />, h);
    await fireEvent.press(await screen.findByRole("button", { name: "Take photo" }));
    expect(takePicture()).toHaveBeenCalledWith({ quality: 1, exif: true });
    expect(await screen.findByLabelText("The photo you chose")).toBeOnTheScreen();
    expect(screen.queryByLabelText("Camera")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Take photo" }));
    expect(await screen.findByLabelText("Camera")).toBeOnTheScreen();
  });

  it("camera access refused: a calm line and Open Settings, the library and search still work", async () => {
    jest
      .mocked(Camera.useCameraPermissions)
      .mockReturnValue([
        { granted: false, status: "denied", canAskAgain: false } as never,
        jest.fn() as never,
        jest.fn() as never,
      ]);
    try {
      const h = await harness({ mode: "standalone", seed: seedLife });
      await renderApp(<IdentifyScreen />, h);
      expect(await screen.findByText(/Camera access is off/)).toBeOnTheScreen();
      expect(screen.getByRole("button", { name: "Open Settings" })).toBeOnTheScreen();
      expect(screen.queryByLabelText("Camera")).toBeNull();
      expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
      await openSearch();
      await typeInSearch("tundra");
      expect(await screen.findByRole("button", { name: /Tundra Swan/ })).toBeOnTheScreen();
    } finally {
      jest.mocked(Camera.useCameraPermissions).mockReset();
      jest
        .mocked(Camera.useCameraPermissions)
        .mockReturnValue([
          { granted: true, status: "granted", canAskAgain: true } as never,
          jest.fn() as never,
          jest.fn() as never,
        ]);
    }
  });

  it("a typed name lists matches with their verdict, and opens the result", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<IdentifyScreen />, h);
    await openSearch();
    await typeInSearch("tundra");
    await fireEvent.press(await screen.findByRole("button", { name: /Tundra Swan, New for your life list/ }));
    expect(nav().navigate).toHaveBeenCalledWith("IdentifyResult", {
      photoUri: null,
      scientificName: "Cygnus columbianus",
    });
    expect(verdictKey({ status: "seen", photos: 0 })).toBe("identify.verdictSeen");
  });

  it("a name nothing matches", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<IdentifyScreen />, h);
    await openSearch();
    await typeInSearch("dragon");
    expect(await screen.findByText(/Nothing on this phone matches that name/)).toBeOnTheScreen();
  });

  it("shows the chosen photo and carries it into the result", async () => {
    jest
      .mocked(ImagePicker.launchImageLibraryAsync)
      .mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///x.jpg" }] } as never);
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<IdentifyScreen />, h);
    await fireEvent.press(await screen.findByRole("button", { name: "Choose photo" }));
    expect(await screen.findByLabelText("The photo you chose")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Choose another photo" })).toBeOnTheScreen();
    // One line says to find it by name: the getting-ready line while it downloads, else the no-model note.
    expect(screen.getByText(/type what you think it is|Find the species by name meanwhile/)).toBeOnTheScreen();
    await typeInSearch("mute");
    await fireEvent.press(await screen.findByRole("button", { name: /Mute Swan/ }));
    expect(nav().navigate).toHaveBeenCalledWith("IdentifyResult", {
      photoUri: "file:///x.jpg",
      scientificName: "Cygnus olor",
    });
  });

  it("a camera that cannot take the photo says so calmly", async () => {
    takePicture().mockRejectedValueOnce(new Error("busy") as never);
    const h = await harness({ mode: "standalone" });
    await renderApp(<IdentifyScreen />, h);
    await fireEvent.press(await screen.findByRole("button", { name: "Take photo" }));
    expect(await screen.findByText(/camera isn't available/)).toBeOnTheScreen();
  });
});

describe("IdentifyScreen with offline identification", () => {
  const s = (
    scientific_name: string,
    matchPercent: number,
    extra: Partial<SpeciesSuggestion> = {},
  ): SpeciesSuggestion => ({
    id: scientific_name,
    scientific_name,
    common_name: null,
    score: matchPercent / 100,
    source: "reference_photo",
    matchPercent,
    ...extra,
  });
  const result = (suggestions: SpeciesSuggestion[]): Identification => ({
    suggestions,
    vectors: [new Float32Array(768).fill(0.036), new Float32Array(768).fill(0.036)],
    modelVersion: "bioclip-2-v1",
    regionKey: null,
    ms: { vectors: 1, rank: 1 },
  });
  async function ready(found: Identification | Error) {
    jest
      .mocked(ImagePicker.launchImageLibraryAsync)
      .mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///bird.jpg", exif: null }] } as never);
    const h = await harness({ paired: true, seed: seedLife });
    jest.spyOn(h.boot.offlineId, "ready", "get").mockReturnValue(true);
    const identify = jest.spyOn(h.boot.offlineId, "identify");
    if (found instanceof Error) identify.mockRejectedValue(found);
    else identify.mockResolvedValue(found);
    await renderApp(<IdentifyScreen />, h);
    await fireEvent.press(await screen.findByRole("button", { name: "Choose photo" }));
    return h;
  }

  it("needs no setup beyond pairing: no download offer, and a picked photo says it's getting ready", async () => {
    jest
      .mocked(ImagePicker.launchImageLibraryAsync)
      .mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///bird.jpg", exif: null }] } as never);
    const h = await harness({ paired: true, seed: seedLife });
    expect((await loadSettings(h.db)).offlineId).toBe(true);
    jest.spyOn(h.boot.offlineId, "ready", "get").mockReturnValue(false);
    Object.defineProperty(h.boot.offlineId, "supported", { value: true });
    await renderApp(<IdentifyScreen />, h);
    expect(screen.queryByText("Download")).toBeNull();
    await fireEvent.press(await screen.findByRole("button", { name: "Choose photo" }));
    expect(await screen.findByText(/Offline identification (is getting ready|downloads on Wi-Fi)/)).toBeOnTheScreen();
  });

  it("a sure match: the top pick with its lifer verdict, the others below, provisional until the hub checks", async () => {
    const h = await ready(
      result([s("Cygnus columbianus", 92, { confident: true }), s("Cygnus olor", 40), s("Anas crecca", 20)]),
    );
    expect(
      await screen.findByRole("button", { name: "New for your life list. Tundra Swan. 92% match" }),
    ).toBeOnTheScreen();
    expect(screen.getByText("Other suggestions")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: /Mute Swan, Photographed/ })).toBeOnTheScreen();
    expect(screen.getByText(/Provisional\. Your computer checks it/)).toBeOnTheScreen();
    // Choose and Take move onto the photo.
    expect(screen.getAllByRole("button", { name: "Choose another photo" })).toHaveLength(1);
    const [check] = await loadChecks(h.db);
    expect(check).toMatchObject({
      scientificName: "Cygnus columbianus",
      photoUri: "file:///bird.jpg",
      provisional: true,
    });
    expect(check.pending?.vectors).toHaveLength(2);
    await fireEvent.press(screen.getByRole("button", { name: /Mute Swan, Photographed/ }));
    expect(nav().navigate).toHaveBeenCalledWith("Compare", {
      photo: { uri: "file:///bird.jpg" },
      options: [
        { scientificName: "Cygnus columbianus", percent: 92 },
        { scientificName: "Cygnus olor", percent: 40 },
        { scientificName: "Anas crecca", percent: 20 },
      ],
      selected: "Cygnus olor",
      confirm: true,
    });
  });

  it("not sure: the genus hint heads the list and every suggestion is shown alike", async () => {
    await ready(
      result([
        s("Cygnus columbianus", 54, {
          confident: false,
          probably: { rank: "genus", name: "Cygnus", taxonClass: "aves" },
        }),
        s("Cygnus olor", 49),
      ]),
    );
    expect(await screen.findByText("Cygnus")).toBeOnTheScreen();
    expect(screen.getByText(/These look alike/)).toBeOnTheScreen();
    expect(screen.getByText("Suggestions")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: /Tundra Swan, New for your life list/ })).toBeOnTheScreen();
  });

  it("a failed match says so plainly and offers Try again", async () => {
    await ready(new Error("out of memory"));
    expect(await screen.findByText(/Couldn't suggest species for this photo/)).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Try again" })).toBeOnTheScreen();
    // The bar's X goes back to the live camera and lets the photo go.
    await barItem("Back to camera").press();
    expect(await screen.findByLabelText("Camera")).toBeOnTheScreen();
    expect(screen.queryByText(/Couldn't suggest species/)).toBeNull();
    expect(() => barItem("Back to camera")).toThrow();
  });

  it("the name search opened from the camera closes back to it with the X", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<IdentifyScreen />, h);
    await openSearch();
    await barItem("Back to camera").press();
    expect(await screen.findByLabelText("Camera")).toBeOnTheScreen();
  });

  it("the computer disagreeing with a chosen species is said once; Keep mine ends it", async () => {
    const h = await harness({
      paired: true,
      seed: async (db) => {
        await seedLife(db);
        await setMeta(db, "identifyRecent", [
          { scientificName: "Cygnus columbianus", photoUri: "file:///a.jpg", hubSuggests: "Cygnus olor" },
        ]);
      },
    });
    await renderApp(<IdentifyScreen />, h);
    expect(await screen.findByRole("button", { name: /Lifer on your computer has a note/ })).toBeOnTheScreen();
    await openSearch();
    expect(await screen.findByText("Mute Swan")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Compare" }));
    expect(nav().navigate).toHaveBeenCalledWith(
      "Compare",
      expect.objectContaining({ selected: "Cygnus olor", confirm: true }),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Keep mine" }));
    expect((await loadChecks(h.db))[0].hubSuggests).toBeNull();
  });
});

describe("IdentifyResultSheet", () => {
  const sheet = (scientificName: string) => (
    <IdentifyResultSheet route={{ params: { photoUri: null, scientificName } }} />
  );

  it("a new species: says so in plain words, marks it seen only on a tap, and offers Undo", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(sheet("Cygnus columbianus"), h);
    expect(await screen.findByText("Tundra Swan")).toBeOnTheScreen();
    expect(screen.getByText("New for your life list")).toBeOnTheScreen();
    expect(await getMark(h.db, "Cygnus columbianus")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Mark as seen" }));
    expect(await screen.findByText("Marked Tundra Swan as seen")).toBeOnTheScreen();
    expect((await getMark(h.db, "Cygnus columbianus"))?.state).toBe("seen");
    await fireEvent.press(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Marked Tundra Swan as seen").catch(() => undefined);
    expect((await getMark(h.db, "Cygnus columbianus"))?.state).toBeNull();
  });

  it("a species you have photographed says how many photos, and has no Mark as seen", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(sheet("Cygnus olor"), h);
    expect(await screen.findByText("Already photographed")).toBeOnTheScreen();
    expect(screen.getByText("2 photos of it in your Gallery.")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "View species" }));
  });
});
