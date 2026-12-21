// What Review needs to know about a photo an import set aside: the species it can be imported as,
// why it was set aside, and which others in its folder were set aside the same way.
import { useTranslation } from "react-i18next";
import type { ApiResponse } from "../../api/client";
import { errorMessage } from "../../lib/errorMessage";
import { formatList } from "../../lib/format";
import { useSpeciesName } from "../../lib/speciesName";

export type SetAsideFile = ApiResponse<"/library/set-aside">["files"][number];
type Suggestion = NonNullable<SetAsideFile["suggestion"]>;
type Species = SetAsideFile["candidates"][number];
/** A species a set-aside photo can be imported as: one in the catalog, or iNaturalist's suggestion. */
export type SetAsideOption = { kind: "species"; species: Species } | { kind: "suggestion"; suggestion: Suggestion };

// Matches the 1 to 5 keys.
const MAX_OPTIONS = 5;

export const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
export const fileNameOf = (p: string) => p.slice(folderOf(p).length + 1) || p;
export const previewUrl = (f: SetAsideFile) => `/api/library/set-aside/${f.id}/preview?size=full`;

export function optionsOf(f: SetAsideFile): SetAsideOption[] {
  // Several species its tags named, or Lifer's guesses from the picture (ReviewPage).
  if (f.candidates.length > 0)
    return f.candidates.slice(0, MAX_OPTIONS).map((species) => ({ kind: "species", species }));
  return f.suggestion ? [{ kind: "suggestion", suggestion: f.suggestion }] : [];
}

/** Photos in one folder set aside the same way, usually one species, so they can be settled together. */
export const sameGroup = (a: SetAsideFile, b: SetAsideFile) =>
  folderOf(a.path) === folderOf(b.path) &&
  a.status === b.status &&
  a.candidates.map((c) => c.id).join() === b.candidates.map((c) => c.id).join() &&
  a.suggestion?.inatTaxonId === b.suggestion?.inatTaxonId;

export function useWhySetAside() {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  return (f: SetAsideFile): string => {
    if (f.error)
      return t("settings.reimport.setAside.whyFailed", {
        reason: errorMessage(f.error, t("settings.reimport.setAside.failedReason")),
      });
    if (f.status === "ambiguous" && f.candidates.length > 1)
      return f.matchedTags.length > 0
        ? t("settings.reimport.setAside.whyTagged", { tags: formatList(f.matchedTags), count: f.candidates.length })
        : t("settings.reimport.setAside.whyName", { count: f.candidates.length });
    if (f.suggestion)
      return t(f.suggestion.exact ? "settings.reimport.review.looksLike" : "settings.reimport.review.maybe", {
        species: speciesName(f.suggestion),
      });
    return f.keywords.length > 0
      ? t("settings.reimport.setAside.whyUnknown", { tags: formatList(f.keywords.slice(0, 3)) })
      : t("settings.reimport.review.noTag");
  };
}
