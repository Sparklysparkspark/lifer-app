import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api } from "../api/client";
import { formatList } from "../lib/format";
import { tauriInvoke } from "../lib/tauri";
import { useDeploymentMode } from "./useDeploymentMode";
import { useToast } from "./useToast";

export interface PhotoEditor {
  id: string;
  name: string;
}

export const SYSTEM_EDITOR_ID = "system";
const CHOICE_KEY = "lifer:photoEditor";
// Installed editors rarely change while the app runs: asked once, and again after Other...
let editorsAsked: Promise<PhotoEditor[]> | null = null;
// A chosen editor that's gone is said once a run, not on every viewer.
let fallbackSaid = false;

function readChoice(): string | null {
  try {
    return localStorage.getItem(CHOICE_KEY);
  } catch {
    return null;
  }
}

/** The chosen editor first, the rest in Lifer's suggested order (the desktop app lists them so).
 *  With no choice, or one no longer installed, the first found leads. */
export function orderEditors(editors: PhotoEditor[], chosen: string | null): PhotoEditor[] {
  return [...editors].sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen));
}

/** Photos to open: a photo id is one exact version, a capture id the photo it shows. `edited`
 *  opens the edited file of a photo that also has a RAW, rather than the RAW. */
export type EditorTargets = ({ captureIds: string[] } | { photoIds: string[] }) & { edited?: boolean };

/** The most photos one "Open in" opens, the API's cap, so a huge selection can't flood the editor. */
export const MAX_OPEN = 200;

/** What to tell the user when not every photo opened, or null when they all did. */
export function openInOutcome(
  t: TFunction,
  editor: string,
  r: { asked: number; opened: number; missingDrives: string[] },
): { tone: "error" | "info"; text: string } | null {
  const notOpened = r.asked - r.opened;
  if (notOpened <= 0) return null;
  const over = Math.max(0, r.asked - MAX_OPEN);
  const missed = notOpened - over;
  const drives = formatList(r.missingDrives.map((d) => `"${d}"`));
  if (r.opened === 0 && over === 0)
    return {
      tone: "error",
      text: drives
        ? t("openIn.connectDrive", { drives, count: r.asked })
        : t("openIn.notFound", { count: r.asked, name: editor }),
    };
  const parts = [t("openIn.partial", { opened: r.opened, total: r.asked, name: editor })];
  if (missed > 0)
    parts.push(drives ? t("openIn.onDrive", { drives, count: missed }) : t("openIn.missing", { count: missed }));
  if (over > 0) parts.push(t("openIn.limit", { max: MAX_OPEN }));
  return { tone: "info", text: parts.join(" ") };
}

/** Editors installed on this computer, the chosen one first, and a way to open photos' files in
 *  one. Empty on a server or in a browser, where the files aren't on this computer; also empty
 *  when none is installed. */
export function useOpenInEditors(): {
  editors: PhotoEditor[];
  openIn: (editor: PhotoEditor, targets: EditorTargets) => void;
  /** Settings' Edit photos with: remembered on this computer. */
  choose: (id: string) => void;
  /** Other...: the system's file picker chooses an app, which then becomes the choice. */
  pickOther: () => Promise<void>;
} {
  const { t } = useTranslation();
  const toast = useToast();
  const local = useDeploymentMode() === "desktop";
  const [found, setFound] = useState<PhotoEditor[]>([]);
  const [choice, setChoice] = useState(readChoice);

  const load = useCallback((fresh: boolean) => {
    const invoke = tauriInvoke();
    if (!invoke) return Promise.resolve([]);
    if (fresh) editorsAsked = null;
    editorsAsked ??= invoke("editors_list").then(
      (l) => (Array.isArray(l) ? (l as PhotoEditor[]) : []),
      () => [],
    );
    return editorsAsked;
  }, []);

  useEffect(() => {
    if (!local) return;
    let live = true;
    void load(false).then((l) => {
      if (!live) return;
      setFound(l);
      const chosen = readChoice();
      if (chosen && l.length > 0 && !l.some((e) => e.id === chosen) && !fallbackSaid) {
        fallbackSaid = true;
        toast.info(t("openIn.fallback", { name: l[0].name }));
      }
    });
    return () => {
      live = false;
    };
  }, [local, load, t, toast]);

  const choose = useCallback((id: string) => {
    try {
      localStorage.setItem(CHOICE_KEY, id);
    } catch {
      // Remembering is a convenience only: this run still uses it.
    }
    setChoice(id);
  }, []);

  const pickOther = useCallback(async () => {
    const invoke = tauriInvoke();
    if (!invoke) return;
    try {
      const picked = (await invoke("editor_pick_other")) as PhotoEditor | null;
      if (!picked) return;
      setFound(await load(true));
      choose(picked.id);
    } catch {
      toast.error(t("openIn.pickFailed"));
    }
  }, [choose, load, t, toast]);

  const openIn = useCallback(
    (editor: PhotoEditor, targets: EditorTargets) => {
      const invoke = tauriInvoke();
      if (!invoke) return;
      const ids = "captureIds" in targets ? targets.captureIds : targets.photoIds;
      const first = ids.slice(0, MAX_OPEN);
      const body =
        "captureIds" in targets
          ? { captureIds: first, edited: targets.edited }
          : { photoIds: first, edited: targets.edited };
      void api
        .post("/originals/editor-paths", body)
        .then(async ({ paths, missingDrives }) => {
          if (paths.length > 0) await invoke("open_in", { editorId: editor.id, paths });
          const outcome = openInOutcome(t, editor.name, { asked: ids.length, opened: paths.length, missingDrives });
          if (outcome?.tone === "error") toast.error(outcome.text);
          else if (outcome) toast.show(outcome.text, { tone: "info", durationMs: null });
        })
        .catch(() => toast.error(t("openIn.failed", { name: editor.name })));
    },
    [t, toast],
  );

  const editors = useMemo(() => orderEditors(found, choice), [found, choice]);
  return { editors, openIn, choose, pickOther };
}
