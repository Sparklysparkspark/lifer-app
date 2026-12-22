import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { TFunction } from "i18next";
import { api, apiPath } from "../api/client";
import type { BarAction } from "../components/SelectionActionRow";
import { errorMessage } from "../lib/errorMessage";
import { photosDeleted } from "../lib/resource";
import { useToast } from "./useToast";
import { useConfirm, type ConfirmFn } from "./useConfirm";
import DeleteVersionsList, { defaultDeleteSelection } from "../components/DeleteVersionsList";
import { countedVersions, notifyVersionChange, type PhotoVersion } from "../lib/photoVersions";

import { pruneSelection, type useSelectMode } from "./useSelectMode";

// Keeps each request one quick transaction, well under the API's 5000 cap for a select all.
const CHUNK = 500;

type LeftOut = { contentHashes: string[]; fingerprints: string[] };
// One delete request's photos and what it left out, restored together so no request outgrows the API's caps.
type Trashed = { captureIds: string[]; leftOut: LeftOut | null };
type Select = Pick<ReturnType<typeof useSelectMode<unknown>>, "selectMode" | "selectedIds" | "setSelectedIds" | "exit">;

// Moving photos to Trash, one from its menu or the selection from the bar, the same on every grid.
// Trash keeps them, so deleting needs no confirm: the toast's Undo restores them.
export function useDeleteCaptures({
  select,
  exitSelectMode = select.exit,
  onDeleted,
  reload,
}: {
  select: Select;
  /** The page's own way out of select mode, when it does more than the plain exit. */
  exitSelectMode?: () => void;
  /** Drops the photos from the page's list; the viewer then moves on, closing only once the list is empty. */
  onDeleted: (captureIds: string[]) => void;
  /** Reads the page again once Undo has put photos back. */
  reload: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  // Always provided in the app; without it (a bare component test) every version goes, as the
  // server would take them with the photo anyway.
  let confirm: ConfirmFn | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- called on every render; the catch only covers a bare component test with no provider
    confirm = useConfirm();
  } catch {
    // No ConfirmProvider.
  }
  const navigate = useNavigate();
  // A second click or a held key while a delete is in flight would send it again.
  const busy = useRef(false);

  /** `leftOut`: what Not wildlife recorded, which Undo forgets again. */
  function showTrashed(count: number, batches: Trashed[], notWildlife: boolean) {
    const total = batches.reduce((n, b) => n + b.captureIds.length, 0);
    toast.show(t(notWildlife ? "gallery.edits.markedNotWildlife" : "gallery.edits.trashed", { count }), {
      tone: "success",
      actions: [
        { label: t("common.view"), onClick: () => navigate("/trash") },
        {
          label: t("common.undo"),
          // Exactly what went, versions included.
          onClick: () =>
            void (async () => {
              for (const { captureIds, leftOut } of batches)
                for (let i = 0; i < captureIds.length; i += CHUNK)
                  await api.post("/trash/restore", {
                    captureIds: captureIds.slice(i, i + CHUNK),
                    ...(leftOut && i === 0 && { leftOut }),
                  });
            })()
              .catch(() => toast.error(t("trash.restoreManyFailed", { count: total })))
              .finally(() => {
                photosDeleted();
                notifyVersionChange();
                reload();
              }),
        },
      ],
    });
  }

  /** `deleteRaw` also deletes each RAW beside an edited original once Trash purges it. `notWildlife`
   *  also keeps their files out of later imports and library scans. */
  async function trash(captureIds: string[], deleteRaw: boolean, then: () => void, notWildlife = false) {
    if (busy.current || captureIds.length === 0) return;
    busy.current = true;
    let deleted = 0;
    const batches: Trashed[] = [];
    try {
      for (let i = 0; i < captureIds.length; i += CHUNK) {
        const res = await api.post("/captures/batch-delete", {
          captureIds: captureIds.slice(i, i + CHUNK),
          deleteRaw,
          ...(notWildlife && { notWildlife }),
        });
        deleted += res.deleted;
        batches.push({
          captureIds: res.trashedIds,
          leftOut: notWildlife ? (res.leftOut ?? { contentHashes: [], fingerprints: [] }) : null,
        });
      }
    } catch (err) {
      toast.error(
        errorMessage(
          err,
          captureIds.length === 1 ? t("gallery.edits.deleteFailed") : t("gallery.edits.deleteManyFailed"),
        ),
      );
      // Earlier chunks did go: they still leave the page and get their Undo.
      if (batches.length === 0) return;
    } finally {
      busy.current = false;
    }
    photosDeleted();
    notifyVersionChange();
    then();
    // A photo whose edit went but whose RAW stayed is still here, now shown by its RAW.
    const gone = new Set(batches.flatMap((b) => b.captureIds));
    const left = captureIds.filter((id) => gone.has(id));
    onDeleted(left);
    if (left.length < captureIds.length) reload();
    showTrashed(deleted, batches, notWildlife);
  }

  /** The versions to delete with a photo: all of them, or the user's pick when it has several.
   *  Null when cancelled. */
  async function chooseVersions(
    captureId: string,
    deleteRaw: boolean,
  ): Promise<{ ids: string[]; deleteRaw: boolean } | null> {
    let versions: PhotoVersion[] = [];
    try {
      versions = (await api.get(apiPath("/captures/{id}/versions", { id: captureId }))).versions;
    } catch {
      // Not knowing its versions, the server's rules decide: an edit over its RAW goes alone.
    }
    if (countedVersions(versions) < 2 || !confirm) return { ids: [captureId], deleteRaw };
    let picked = defaultDeleteSelection(versions, deleteRaw);
    const ok = await confirm({
      title: t("versions.delete.title", { count: countedVersions(versions) }),
      message: <DeleteVersionsList versions={versions} deleteRaw={deleteRaw} onChange={(s) => (picked = s)} />,
      confirmLabel: t("versions.delete.confirm"),
      danger: true,
    });
    if (!ok || picked.size === 0) return null;
    const rawPicked = versions.some((v) => v.rawOnly && picked.has(v.captureId));
    return { ids: [...picked], deleteRaw: deleteRaw || rawPicked };
  }

  return {
    deletePhoto: async (captureId: string, deleteRaw = false) => {
      const choice = await chooseVersions(captureId, deleteRaw);
      if (!choice) return;
      await trash(choice.ids, choice.deleteRaw, () =>
        select.setSelectedIds((prev) =>
          pruneSelection(
            prev,
            [...prev].filter((id) => id !== captureId),
          ),
        ),
      );
    },
    deleteSelected: async (deleteRaw = false) => {
      if (select.selectMode) await trash([...select.selectedIds], deleteRaw, exitSelectMode);
    },
    /** Correct the ID's Not wildlife: to Trash, and never imported again. */
    notWildlifePhoto: async (captureId: string) =>
      trash(
        [captureId],
        false,
        () =>
          select.setSelectedIds((prev) =>
            pruneSelection(
              prev,
              [...prev].filter((id) => id !== captureId),
            ),
          ),
        true,
      ),
    notWildlifeSelected: async () => {
      if (select.selectMode) await trash([...select.selectedIds], false, exitSelectMode, true);
    },
  };
}

/** The selection bar's Delete, plus "Delete with RAW files" in its More menu when a RAW sits beside an edited original. */
export function deleteBarActions(
  t: TFunction,
  selectedHaveRaw: boolean,
  deleteSelected: (deleteRaw?: boolean) => void,
): BarAction[] {
  return [
    ...(selectedHaveRaw
      ? [
          {
            key: "deleteWithRaw",
            label: t("gallery.select.deleteWithRaw"),
            onClick: () => void deleteSelected(true),
            variant: "danger" as const,
            menuOnly: true,
          },
        ]
      : []),
    {
      key: "delete",
      label: t("gallery.select.deleteSelected"),
      onClick: () => void deleteSelected(),
      variant: "danger",
    },
  ];
}
