// What Review needs to know about a photo an import set aside: the species it can be imported as,
// why it was set aside, and which others in its folder were set aside the same way.
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { api, type ApiResponse } from "../../api/client";
import type { TreeNode } from "../../components/FolderTree";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatList } from "../../lib/format";
import { useSpeciesName } from "../../lib/speciesName";

export type SetAsideFile = ApiResponse<"/library/set-aside">["files"][number];
export type Folder = ApiResponse<"/library/set-aside/folders">["folders"][number];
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

/** Photos in one folder set aside the same way, usually one species, so they can be settled together:
 *  the server's group, split where Lifer's guesses for single photos differ. */
export const sameGroup = (a: SetAsideFile, b: SetAsideFile) =>
  a.groupKey === b.groupKey && a.candidates.map((c) => c.id).join() === b.candidates.map((c) => c.id).join();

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

/** Each folder photos wait in, and each folder above them where two branches meet, so a parent
 *  can be ignored with everything under it. Counts include subfolders. */
export function folderNodes(list: Folder[]): TreeNode[] {
  const below = new Map<string, Set<string>>();
  for (const f of list)
    for (let child = f.path, up = folderOf(child); up && up !== child; child = up, up = folderOf(up)) {
      const kids = below.get(up) ?? new Set<string>();
      // Walked from here already, and everything above it with it.
      if (kids.has(child)) break;
      below.set(up, kids.add(child));
    }
  const kept = new Set(list.map((f) => f.path));
  for (const [dir, kids] of below) if (kids.size > 1) kept.add(dir);
  const parentOf = (p: string) => {
    for (let child = p, up = folderOf(p); up && up !== child; child = up, up = folderOf(up))
      if (kept.has(up)) return up;
    return null;
  };
  const total = new Map<string, number>();
  for (const f of list)
    for (let at: string | null = f.path; at !== null; at = parentOf(at)) total.set(at, (total.get(at) ?? 0) + f.count);
  return [...kept].sort().map((key) => {
    const parent = parentOf(key);
    return { key, parent, name: parent ? key.slice(parent.length + 1) : key, count: total.get(key) ?? 0 };
  });
}

/** Ignores folders at once, with an Undo toast. */
export function useIgnoreFolders(onChanged: () => void) {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(
    async (paths: string[]) => {
      try {
        const { ignored } = await api.post("/library/set-aside/folders/ignore", { paths });
        onChanged();
        const undo = () =>
          api
            .post("/library/set-aside/folders/unignore", { paths })
            .then(onChanged, (err: unknown) => toast.error(errorMessage(err, t("review.folders.undoFailed"))));
        toast.show(t("review.folders.ignored", { count: paths.length, photos: ignored }), {
          tone: "success",
          actions: [{ label: t("common.undo"), onClick: () => void undo() }],
        });
      } catch (err) {
        toast.error(errorMessage(err, t("review.folders.failed")));
      }
    },
    [onChanged, t, toast],
  );
}
