import { useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "./useToast";
import { tauriInvoke } from "../lib/tauri";

/** Why a dropped folder couldn't be taken: a browser never says where it is, and only the desktop
 *  app on a Mac can find out (dropped_folders.rs). */
export type FolderDropHint = "browser" | "desktop" | null;

/** A drop target. Dropped files go to `onFiles`, dropped folders by their path to `onFolders`; a
 *  folder whose path can't be known (or with no `onFolders`) sets `hint` instead, also told to `onHint`. */
export function useFolderDrop(
  onFiles: ((files: File[]) => void) | null,
  onFolders?: (paths: string[]) => void,
  onHint?: (hint: "browser" | "desktop") => void,
) {
  const [dragging, setDragging] = useState(false);
  const [hint, setHint] = useState<FolderDropHint>(null);
  const over = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragging(true);
  };
  const dropProps = {
    onDragEnter: over,
    onDragOver: over,
    // Moving onto a child fires dragleave on this element too; only leaving it entirely counts.
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDragging(false);
      // Read now: the drop's data is gone once this handler returns.
      const items = Array.from(e.dataTransfer.items).filter((i) => i.kind === "file");
      const isFolder = items.map((i) => i.webkitGetAsEntry?.()?.isDirectory === true);
      const files = Array.from(e.dataTransfer.files).filter((_, i) => !isFolder[i]);
      if (files.length > 0) onFiles?.(files);
      if (!isFolder.includes(true)) return setHint(null);
      const invoke = tauriInvoke();
      void (invoke && onFolders ? (invoke("dropped_folders") as Promise<string[] | null>) : Promise.resolve(null))
        .catch(() => null)
        .then((paths) => {
          if (paths?.length) onFolders?.(paths);
          const next = paths?.length ? null : invoke ? "desktop" : "browser";
          setHint(next);
          if (next) onHint?.(next);
        });
    },
  };
  return { dragging, hint, dropProps };
}

/** Toasts why a dropped folder couldn't be taken, for a drop target with no room to say it. */
export function useFolderDropToast(button: string) {
  const { t } = useTranslation();
  const toast = useToast();
  return (hint: "browser" | "desktop") =>
    toast.info(t(hint === "browser" ? "folderDrop.browser" : "folderDrop.desktop", { button }));
}
