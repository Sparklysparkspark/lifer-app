import path from "node:path";
import {
  TAXON_CLASS_LABEL,
  birdFamilyCommonName,
  formatDatePattern,
  namedFolder,
  otherTaxaGroupLabel,
  renderFolderName,
  type FolderLevel,
  type PhotoFacts,
  type FolderNaming,
  type NamedLevel,
  type TaxonClass,
  type TripKind,
} from "@lifer/shared";
import { sanitizeForFilesystem } from "./speciesFolderName.js";

// Other Taxa species store iNat's lowercased iconic taxon ("insecta") in taxon_class, which
// TAXON_CLASS_LABEL doesn't know. inatIconicTaxon ("Insecta") gives otherTaxaGroupLabel the Latin
// and English forms, chosen by species_naming_styles; without it, taxon_class is title-cased.
function taxonLabel(taxonClass: string | null, inatIconicTaxon: string | null, namingStyles: string[]): string {
  if (!taxonClass) return "Other";
  const known = TAXON_CLASS_LABEL[taxonClass as TaxonClass];
  if (known) return known;
  if (inatIconicTaxon) return otherTaxaGroupLabel(inatIconicTaxon, namingStyles);
  return taxonClass.charAt(0).toUpperCase() + taxonClass.slice(1);
}

const pad = (n: number) => String(n).padStart(2, "0");

// One folder per level of the kind's filing rule (packages/shared/src/folderLayout.ts), outermost
// first, under its top folder, then the RAW/Adjusted/Video folder unless the rule leaves it out. A level the photo has no value for is skipped,
// except "Wildlife <year>", which keeps its "Wildlife Undated" folder so existing paths stay put.
// Only managedFolders.ts calls this: everything else files through its speciesFolder, which
// fills the taxon, place and naming options consistently.
export function originalsFolder(
  baseDir: string,
  opts: {
    layout: readonly string[];
    topFolder?: string | null;
    speciesFolderName: string;
    taxonClass: string | null;
    taxonOrder?: string | null;
    family?: string | null;
    /** The species' scientific name: its genus folder, and what a species folder stands for. */
    scientificName?: string | null;
    /** How the rule names each taxon level's folders, from the person's own (folderNaming.ts). */
    naming?: FolderNaming;
    // Other Taxa only; see taxonLabel.
    inatIconicTaxon?: string | null;
    namingStyles?: string[];
    tripName?: string | null;
    /** The trip's kind, for "name:" levels' {trip} and {event}; a trip when not given. */
    tripKind?: TripKind | null;
    /** The camera model, for "name:" levels' {camera}. */
    camera?: string | null;
    /** A Vehicles photo's facts, for "name:" levels' vehicle tokens. */
    vehicle?: PhotoFacts["vehicle"];
    /** A Sports photo's event's season and sport, for "name:" levels' {season} and {sport}. */
    season?: string | null;
    sport?: string | null;
    /** The region's country and province names (regions/photoPlace.ts). */
    country?: string | null;
    province?: string | null;
    locationLabel?: string | null;
    takenAt: Date | null;
    /** The camera's wall-clock capture time (exif.ts's CaptureTime.wallClock), when known: the
     *  date folders go by it, so they're the same whatever zone the server runs in. */
    takenAtWallClock?: string | null;
    subfolder: "RAW" | "Adjusted" | "Video" | "Audio" | null;
  },
): string {
  const t = opts.takenAt;
  const day =
    opts.takenAtWallClock?.slice(0, 10) ??
    (t ? `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}` : null);
  const name = (v: string | null | undefined) => (v ? sanitizeForFilesystem(v) : null);
  const folders: Record<FolderLevel, string | null> = {
    wildlifeYear: `Wildlife ${day?.slice(0, 4) ?? "Undated"}`,
    year: day?.slice(0, 4) ?? null,
    month: day?.slice(0, 7) ?? null,
    date: day,
    trip: opts.tripName && name(opts.tripName) ? path.join("Trips", name(opts.tripName)!) : null,
    country: name(opts.country),
    province: name(opts.province),
    place: name(opts.locationLabel),
    // Stryker disable next-line ArrayDeclaration: equivalent, an unknown style in the list falls back to the same English name as none
    group: null,
    order: null,
    family: null,
    genus: null,
    species: null,
  };
  // Lifer's own name for a taxon level, unless the rule names that level its own way.
  const taxon = (level: NamedLevel, key: string | null | undefined, common: string | null, scientific: string) => {
    if (!key) return null;
    const naming = opts.naming?.[level];
    return name(naming ? namedFolder(level, key, { common, scientific }, naming) : (common ?? scientific));
  };
  const group = taxonLabel(opts.taxonClass, opts.inatIconicTaxon ?? null, opts.namingStyles ?? []);
  folders.group = taxon("group", opts.taxonClass ?? "other", group, group);
  folders.order = taxon("order", opts.taxonOrder, null, opts.taxonOrder ?? "");
  // A bird family's English name only when a naming asks for it; Lifer's own folders stay Latin.
  const familyCommon = opts.naming?.family ? birdFamilyCommonName(opts.family) : null;
  folders.family = taxon("family", opts.family, familyCommon, opts.family ?? "");
  const genus = opts.scientificName?.split(" ")[0] ?? null;
  folders.genus = taxon("genus", genus, null, genus ?? "");
  folders.species =
    opts.naming?.species && opts.scientificName
      ? taxon("species", opts.scientificName, opts.speciesFolderName, opts.speciesFolderName)
      : opts.speciesFolderName;
  const label = name(opts.tripName) ?? name(opts.locationLabel);
  const facts = {
    day,
    trip: opts.tripName ? { name: opts.tripName, kind: opts.tripKind ?? "trip" } : null,
    place: opts.locationLabel ?? null,
    country: opts.country ?? null,
    province: opts.province ?? null,
    camera: opts.camera ?? null,
    vehicle: opts.vehicle,
    season: opts.season ?? null,
    sport: opts.sport ?? null,
  };
  // Stored "date:" and "dateLabel:" levels keep their own rendering below, never their patternOf
  // form, so existing paths stay put.
  const folderFor = (level: string): string | null => {
    if (level.startsWith("name:")) return renderFolderName(level.slice(5), facts);
    if (level.startsWith("fixed:")) return name(level.slice(6));
    if (level.startsWith("date:")) return day ? name(formatDatePattern(level.slice(5), day)) : null;
    if (level.startsWith("dateLabel:")) {
      const date = day ? formatDatePattern(level.slice(10), day) : null;
      return name([date, label].filter(Boolean).join(" "));
    }
    return folders[level as FolderLevel];
  };
  const parts = opts.layout.map(folderFor).filter((f): f is string => !!f);
  const top = name(opts.topFolder);
  return path.join(baseDir, ...(top ? [top] : []), ...parts, ...(opts.subfolder ? [opts.subfolder] : []));
}
