import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, type ApiResponse } from "../../api/client";
import { useDeploymentMode } from "../../hooks/useDeploymentMode";
import { formatNumber } from "../../lib/format";
import Button, { IconButton } from "../Button";
import Chevron from "../Chevron";
import FolderList from "../FolderList";
import { Tooltip } from "../Tooltip";

type Listed = ApiResponse<"/uploads/source-folders">;
/** One folder, or several read into one import, offered again together. */
interface Entry {
  paths: string[];
  lastImportedAt: string;
}

const parts = (p: string) => p.split(/[\\/]/).filter(Boolean);
const folderName = (p: string) => parts(p).pop() ?? p;
// Past this many, the rest wait behind "Show more", so years of imports don't fill the page.
const SHOWN = 6;
// A set with more folders than this is named by its count, its folders listed on expand.
const NAMED = 3;

// Desktop: folders imported from before, each with a quiet count of photos added since. The count
// only compares names, sizes and dates (nothing is read), one folder at a time, when the page opens.
// Nothing is imported until the user clicks.
export default function RecentImportFolders({
  onImport,
  busyPath,
}: {
  onImport: (paths: string[]) => void;
  /** The folder being read right now. */
  busyPath: string | null;
}) {
  const { t } = useTranslation();
  const desktop = useDeploymentMode() === "desktop";
  const [entries, setEntries] = useState<Entry[]>([]);
  // undefined while counting, null when the folder is gone or its drive unplugged.
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void (async () => {
      const listed: Listed = await api.get("/uploads/source-folders").catch(() => ({ folders: [], sets: [] }));
      if (cancelled) return;
      const list = [
        ...listed.folders.map((f) => ({ paths: [f.path], lastImportedAt: f.lastImportedAt })),
        ...(listed.sets ?? []),
      ].sort((a, b) => b.lastImportedAt.localeCompare(a.lastImportedAt));
      setEntries(list);
      for (const path of new Set(list.flatMap((e) => e.paths))) {
        const res = await api.post("/uploads/source-folders/new-count", { path }).catch(() => null);
        if (cancelled) return;
        setCounts((prev) => ({ ...prev, [path]: res?.available ? res.newCount : null }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  // A set offers only its folders still there; one with none left is hidden like a single folder.
  const shown = entries
    .map((e) => ({ ...e, paths: e.paths.filter((p) => counts[p] !== null) }))
    .filter((e) => e.paths.length > 0);
  if (!desktop || shown.length === 0) return null;
  // Same-named folders (DCIM, 100CANON) show their parent too.
  const names = shown.flatMap((e) => e.paths.map(folderName));
  const nameOf = (path: string) => {
    const name = folderName(path);
    return names.filter((n) => n === name).length > 1 ? parts(path).slice(-2).join("/") : name;
  };
  const hidden = shown.length - SHOWN;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-callout text-muted">{t("import.recentFolders.title")}</span>
      {(all ? shown : shown.slice(0, SHOWN)).map((e) => {
        const key = e.paths.join("\n");
        const counted = e.paths.map((p) => counts[p]);
        // Shown once every folder is counted.
        const count = counted.some((n) => n === undefined)
          ? undefined
          : counted.reduce<number>((a, n) => a + (n ?? 0), 0);
        const name =
          e.paths.length === 1
            ? nameOf(e.paths[0])
            : e.paths.length <= NAMED
              ? e.paths.map(nameOf).join(", ")
              : t("import.recentFolders.setOf", { count: e.paths.length, formatted: formatNumber(e.paths.length) });
        const isOpen = open === key;
        return (
          <div key={key} className={`flex items-center gap-1 ${isOpen ? "basis-full flex-wrap" : ""}`}>
            <Tooltip content={{ label: e.paths.length === 1 ? e.paths[0] : e.paths.map(nameOf).join(", ") }}>
              {(tip) => (
                <Button
                  {...tip}
                  variant="secondary"
                  size="sm"
                  loading={busyPath != null && e.paths.includes(busyPath)}
                  disabled={busyPath != null || count === 0}
                  aria-label={t("import.recentFolders.importNew", { name })}
                  onClick={() => onImport(e.paths)}
                >
                  <span className={`truncate ${e.paths.length > 1 ? "max-w-72" : "max-w-48"}`}>{name}</span>
                  {count != null && (
                    <span className="shrink-0 text-muted">
                      {count > 0
                        ? t("import.recentFolders.newCount", { count, formatted: formatNumber(count) })
                        : t("import.recentFolders.nothingNew")}
                    </span>
                  )}
                </Button>
              )}
            </Tooltip>
            {e.paths.length > 1 && (
              <IconButton
                tone="plain"
                aria-expanded={isOpen}
                aria-label={t("import.recentFolders.showFolders", { name })}
                onClick={() => setOpen(isOpen ? null : key)}
              >
                <Chevron open={isOpen} />
              </IconButton>
            )}
            {isOpen && (
              <div className="basis-full pl-2">
                <FolderList label={name} folders={e.paths.map((path) => ({ path }))} />
              </div>
            )}
          </div>
        );
      })}
      {hidden > 0 && (
        <Button variant="link" size="sm" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all
            ? t("import.recentFolders.fewer")
            : t("import.recentFolders.more", { count: hidden, formatted: formatNumber(hidden) })}
        </Button>
      )}
    </div>
  );
}
