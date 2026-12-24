import path from "node:path";
import { FOLDER_LAYOUT_PRESETS, patternOf, renderFolderName, type FolderLevel } from "@lifer/shared";
import { describe, expect, it } from "vitest";
import { originalsFolder } from "./organizedPath.js";

const base = path.join(path.sep, "Library");
const { species, year, date, trip, location } = FOLDER_LAYOUT_PRESETS;
const combined: FolderLevel[] = ["country", "province", "place", "wildlifeYear", "group", "species"];
const osprey = {
  layout: species,
  speciesFolderName: "Osprey",
  taxonClass: "aves",
  takenAt: null,
  subfolder: "RAW" as const,
};
// A photo with a value for every level.
const full = {
  ...osprey,
  taxonOrder: "Accipitriformes",
  family: "Pandionidae",
  tripName: "Alberta 2024",
  country: "Canada",
  province: "Alberta",
  locationLabel: "Pigeon Lake",
  takenAtWallClock: "2024-06-01T08:30:00",
};
const lib = (...parts: string[]) => path.join(base, ...parts);

describe("originalsFolder", () => {
  it("files by taxon and species by default", () => {
    expect(originalsFolder(base, osprey)).toBe(lib("Birds", "Osprey", "RAW"));
  });

  it("builds every preset", () => {
    expect(originalsFolder(base, { ...full, layout: species })).toBe(lib("Birds", "Osprey", "RAW"));
    expect(originalsFolder(base, { ...full, layout: year })).toBe(lib("Wildlife 2024", "Birds", "Osprey", "RAW"));
    expect(originalsFolder(base, { ...full, layout: date })).toBe(lib("2024", "2024-06-01", "RAW"));
    expect(originalsFolder(base, { ...full, layout: trip })).toBe(
      lib("Trips", "Alberta 2024", "Birds", "Osprey", "RAW"),
    );
    expect(originalsFolder(base, { ...full, layout: location })).toBe(
      lib("Canada", "Alberta", "Pigeon Lake", "Birds", "Osprey", "RAW"),
    );
    // Both old switches on, as the migration maps it.
    expect(originalsFolder(base, { ...full, layout: combined })).toBe(
      lib("Canada", "Alberta", "Pigeon Lake", "Wildlife 2024", "Birds", "Osprey", "RAW"),
    );
  });

  it("builds custom orders, with month, order and family levels", () => {
    expect(originalsFolder(base, { ...full, layout: ["species", "year", "month"] })).toBe(
      lib("Osprey", "2024", "2024-06", "RAW"),
    );
    expect(originalsFolder(base, { ...full, layout: ["group", "order", "family", "species", "date"] })).toBe(
      lib("Birds", "Accipitriformes", "Pandionidae", "Osprey", "2024-06-01", "RAW"),
    );
  });

  it("skips a level the photo has no value for", () => {
    const every: FolderLevel[] = ["trip", "country", "province", "place", "year", "order", "group", "species"];
    expect(originalsFolder(base, { ...osprey, layout: every })).toBe(lib("Birds", "Osprey", "RAW"));
    // No trip: the Trip preset falls back to the Species layout.
    expect(originalsFolder(base, { ...full, tripName: null, layout: trip })).toBe(lib("Birds", "Osprey", "RAW"));
    expect(originalsFolder(base, { ...full, province: null, locationLabel: null, layout: location })).toBe(
      lib("Canada", "Birds", "Osprey", "RAW"),
    );
    expect(originalsFolder(base, { ...full, country: null, province: null, layout: location })).toBe(
      lib("Pigeon Lake", "Birds", "Osprey", "RAW"),
    );
    // Undated: Date's folders go, but "Wildlife Undated" stays where it always was.
    expect(originalsFolder(base, { ...full, takenAtWallClock: null, layout: date })).toBe(lib("RAW"));
    expect(originalsFolder(base, { ...osprey, layout: year })).toBe(lib("Wildlife Undated", "Birds", "Osprey", "RAW"));
  });

  it("sanitises names from regions, place names, trips and the taxonomy", () => {
    const odd = {
      ...full,
      country: "Côte d'Ivoire",
      province: "Lagunes/Abidjan",
      locationLabel: "Kenai: Alaska/USA.",
      tripName: "Trip?*",
    };
    expect(originalsFolder(base, { ...odd, layout: ["trip", "country", "province", "place", "species"] })).toBe(
      lib("Trips", "Trip", "Côte d'Ivoire", "LagunesAbidjan", "Kenai AlaskaUSA", "Osprey", "RAW"),
    );
  });

  it("puts a species with no taxon class under Other", () => {
    expect(originalsFolder(base, { ...osprey, taxonClass: null, subfolder: "Video" })).toBe(
      lib("Other", "Osprey", "Video"),
    );
  });

  it("names an Other Taxa group in English by default, or Latin when the naming style asks", () => {
    const insect = { ...osprey, taxonClass: "insecta", inatIconicTaxon: "Insecta" };
    expect(originalsFolder(base, insect)).toBe(lib("Insects", "Osprey", "RAW"));
    expect(originalsFolder(base, { ...insect, namingStyles: ["latin"] })).toBe(lib("Insecta", "Osprey", "RAW"));
  });

  it("title-cases an unknown taxon class when there's no iconic taxon to name it by", () => {
    expect(originalsFolder(base, { ...osprey, taxonClass: "arachnida" })).toBe(lib("Arachnida", "Osprey", "RAW"));
  });

  it("goes by the camera's wall-clock date, whatever zone the server runs in", () => {
    const opts = { ...osprey, takenAtWallClock: "2025-12-31T23:30:00", takenAt: new Date(2026, 0, 1, 12) };
    expect(originalsFolder(base, { ...opts, layout: year })).toBe(lib("Wildlife 2025", "Birds", "Osprey", "RAW"));
    expect(originalsFolder(base, { ...opts, layout: date })).toBe(lib("2025", "2025-12-31", "RAW"));
  });

  it("falls back to the capture time's date", () => {
    const opts = { ...osprey, takenAt: new Date(2024, 5, 1) };
    expect(originalsFolder(base, { ...opts, layout: year })).toBe(lib("Wildlife 2024", "Birds", "Osprey", "RAW"));
    expect(originalsFolder(base, { ...opts, layout: date })).toBe(lib("2024", "2024-06-01", "RAW"));
  });

  it("writes the user's own date formats, fixed folders, dated labels and a top folder", () => {
    expect(
      originalsFolder(base, {
        ...full,
        layout: ["fixed:Wildlife", "year", "date:MM", "date:DD MMM", "species"],
        topFolder: "RAW",
        subfolder: null,
      }),
    ).toBe(lib("RAW", "Wildlife", "2024", "06", "01 Jun", "Osprey"));
    expect(originalsFolder(base, { ...full, layout: ["dateLabel:YYYYMMDD"], subfolder: "RAW" })).toBe(
      lib("20240601 Alberta 2024", "RAW"),
    );
    // Undated: the date part goes, the label stays; nothing at all drops the folder.
    expect(
      originalsFolder(base, { ...full, takenAtWallClock: null, layout: ["dateLabel:YYYY", "date:YYYY_MM", "species"] }),
    ).toBe(lib("Alberta 2024", "Osprey", "RAW"));
  });
});

describe("originalsFolder with the person's own folder naming", () => {
  const families = {
    Anatidae: "14_Ducks_Geese_Swans",
    Laridae: "180_Gulls_Terns_Skimmers",
    Phalacrocoracidae: "252_Cormorants",
    Corvidae: "364_Crows_Jays",
  };
  const naming = {
    group: { style: "mine" as const, pattern: null, folders: { aves: "Birds" } },
    family: {
      style: "mine" as const,
      pattern: {
        name: "common" as const,
        separator: "_" as const,
        number: "asFolders" as const,
        numberSeparator: "_",
        numberWidth: 0,
      },
      folders: families,
    },
  };
  const layout = ["date:YYYY Pictures", "fixed:Animals", "group", "family", "species"];
  const bird = (family: string, species: string) =>
    originalsFolder(base, {
      ...full,
      layout,
      topFolder: "Camera Raw",
      family,
      speciesFolderName: species,
      scientificName: "X y",
      naming,
      subfolder: null,
    });

  it("files into the family folder that already exists, by its exact name", () => {
    expect(bird("Anatidae", "Mallard")).toBe(
      lib("Camera Raw", "2024 Pictures", "Animals", "Birds", "14_Ducks_Geese_Swans", "Mallard"),
    );
  });

  it("names a new family folder the same way, numbered between its neighbours", () => {
    expect(bird("Gaviidae", "Common Loon")).toBe(
      lib("Camera Raw", "2024 Pictures", "Animals", "Birds", "181_Loons", "Common Loon"),
    );
    expect(bird("Turdidae", "American Robin")).toBe(
      lib("Camera Raw", "2024 Pictures", "Animals", "Birds", "365_Thrushes_Allies", "American Robin"),
    );
  });

  it("presets name every level one way, and no naming keeps Lifer's names", () => {
    const preset = (style: "common" | "scientific" | "numbered") =>
      originalsFolder(base, {
        ...full,
        layout: ["family"],
        family: "Anatidae",
        naming: { family: { style, pattern: null, folders: families } },
        subfolder: null,
      });
    expect(preset("common")).toBe(lib("Ducks, Geese, and Waterfowl"));
    expect(preset("scientific")).toBe(lib("Anatidae"));
    expect(preset("numbered")).toBe(lib("08 Ducks, Geese, and Waterfowl"));
    expect(
      originalsFolder(base, {
        ...full,
        layout: ["family", "genus"],
        scientificName: "Pandion haliaetus",
        subfolder: null,
      }),
    ).toBe(lib("Pandionidae", "Pandion"));
  });
});

describe("patternOf", () => {
  const levels = [
    "year",
    "month",
    "date",
    "country",
    "province",
    "place",
    "fixed:Shots {2019}",
    "date:YYYY-MM-DD",
    "date:MMMM YYYY Pictures",
    "date:DD MMM",
    "dateLabel:YYYY-MM-DD",
    "dateLabel:DD MMM",
  ];
  const photos = [
    { tripName: "Kenya", country: "Kenya", province: "Rift Valley", locationLabel: "Naivasha" },
    { tripName: null, locationLabel: "Naivasha" },
    { tripName: null },
  ];
  const days = ["2026-03-03T08:00:00", "2026-11-11T08:00:00", null];

  it("writes the same folder as today's levels, for dated and undated photos", () => {
    for (const level of levels)
      for (const photo of photos)
        for (const wallClock of days) {
          const expected = originalsFolder(base, {
            ...osprey,
            ...photo,
            layout: [level],
            takenAtWallClock: wallClock,
            subfolder: null,
          });
          const name = renderFolderName(patternOf(level)!, {
            day: wallClock?.slice(0, 10) ?? null,
            trip: photo.tripName ? { name: photo.tripName, kind: "trip" } : null,
            place: photo.locationLabel,
            country: photo.country,
            province: photo.province,
          });
          expect(path.join(base, name ?? ""), `${level} ${wallClock}`).toBe(expected);
        }
  });

  // Where the pattern form says it differently, filing keeps the stored level's own folder: these
  // are what Lifer writes today, and stay so.
  it("keeps today's folder where the pattern form would differ", () => {
    const one = (level: string, tripName: string, wallClock: string | null) =>
      originalsFolder(base, { ...osprey, tripName, layout: [level], takenAtWallClock: wallClock, subfolder: null });
    const pattern = (level: string, trip: string, day: string | null) =>
      renderFolderName(patternOf(level)!, { day, trip: { name: trip, kind: "trip" } });
    // Undated: today's level drops the date words with the date.
    expect(one("dateLabel:MMMM YYYY Pictures", "Kenya", null)).toBe(lib("Kenya"));
    expect(pattern("dateLabel:MMMM YYYY Pictures", "Kenya", null)).toBe("Pictures Kenya");
    // A trip name with the year in it: today's level writes the year twice.
    expect(one("dateLabel:YYYY", "Kenya 2026", "2026-03-14T08:00:00")).toBe(lib("2026 Kenya 2026"));
    expect(pattern("dateLabel:YYYY", "Kenya 2026", "2026-03-14")).toBe("Kenya 2026");
  });
});

describe("originalsFolder with name: levels", () => {
  const general = { speciesFolderName: "", taxonClass: null, takenAt: null, subfolder: "Adjusted" as const };
  it("renders patterns from the photo's facts", () => {
    expect(
      originalsFolder(base, {
        ...general,
        layout: ["fixed:Events", "name:{event} {year}"],
        tripName: "Christmas",
        tripKind: "event",
        takenAtWallClock: "2026-12-25T10:00:00",
      }),
    ).toBe(lib("Events", "Christmas 2026", "Adjusted"));
    expect(
      originalsFolder(base, {
        ...general,
        layout: ["name:{year}", "name:{date} {trip or place}", "name:{camera}"],
        locationLabel: "Nairobi",
        camera: "Canon EOS R5",
        takenAtWallClock: "2026-03-14T08:00:00",
      }),
    ).toBe(lib("2026", "2026-03-14 Nairobi", "Canon EOS R5", "Adjusted"));
    // Undated: one "Undated" folder, not a pile at the top.
    expect(originalsFolder(base, { ...general, layout: ["name:{year}", "name:{date}"] })).toBe(
      lib("Undated", "Undated", "Adjusted"),
    );
  });
});
