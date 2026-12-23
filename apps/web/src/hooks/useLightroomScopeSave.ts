// Saves Lightroom Classic's folder choice from any picker (the import page, Review, Settings), with
// Undo: the choice goes back, and so do the folders ignored in Review that a newly chosen folder was
// narrowed out of.
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import type { Scope } from "../pages/import/LightroomScope";
import { useToast } from "./useToast";

// The most folders the restore and unignore routes take at once; a choice can narrow out more.
const SLICE = 5000;

/** `onChanged` hears the scope now saved: the new one, or the old one after Undo. */
export function useLightroomScopeSave(onChanged?: (path: string, scope: Scope) => void) {
  const { t } = useTranslation();
  const toast = useToast();
  return async function save(path: string, before: Scope, scope: Scope): Promise<boolean> {
    try {
      const { unignored, ignored } = await api.post("/lightroom/scope", { path, scope });
      onChanged?.(path, scope);
      const undo = async () => {
        try {
          // Review's folders first: they don't need the catalogue, which may be on a drive unplugged since.
          // The holding rule first, so its folders are never unignored for a moment a scan could catch.
          for (let i = 0; i < unignored.length; i += SLICE)
            await api.post("/library/set-aside/folders/restore", { rules: unignored.slice(i, i + SLICE) });
          for (let i = 0; i < ignored.length; i += SLICE)
            await api.post("/library/set-aside/folders/unignore", { paths: ignored.slice(i, i + SLICE) });
          await api.post("/lightroom/scope", { path, scope: before, review: false });
          onChanged?.(path, before);
        } catch (err) {
          toast.error(errorMessage(err, t("lightroom.folders.failed")));
        }
      };
      toast.show(t("lightroom.folders.saved"), {
        tone: "success",
        actions: [{ label: t("common.undo"), onClick: () => void undo() }],
      });
      return true;
    } catch (err) {
      toast.error(errorMessage(err, t("lightroom.folders.failed")));
      return false;
    }
  };
}
