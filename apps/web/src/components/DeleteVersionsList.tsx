// The versions of a photo being deleted, each ticked to go or unticked to keep. The photo's own
// capture (its original, or the RAW its edits were made from) takes every version with it, so
// ticking it ticks them all. A RAW is kept unless asked for.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Checkbox from "./Checkbox";
import { versionNames, type PhotoVersion } from "../lib/photoVersions";

export function defaultDeleteSelection(versions: readonly PhotoVersion[], deleteRaw: boolean): Set<string> {
  return new Set(versions.filter((v) => deleteRaw || !v.rawOnly).map((v) => v.captureId));
}

export default function DeleteVersionsList({
  versions,
  deleteRaw,
  onChange,
}: {
  versions: readonly PhotoVersion[];
  deleteRaw: boolean;
  onChange: (selected: Set<string>) => void;
}) {
  const { t } = useTranslation();
  const names = useMemo(() => versionNames(t, versions), [t, versions]);
  const [selected, setSelected] = useState(() => defaultDeleteSelection(versions, deleteRaw));
  const group = versions.find((v) => v.isGroup);
  const all = !!group && selected.has(group.captureId);
  useEffect(
    () => onChange(all ? new Set(versions.map((v) => v.captureId)) : selected),
    [all, selected, versions, onChange],
  );

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="mt-2 flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
      <p>{t("versions.delete.intro")}</p>
      <ul className="flex flex-col gap-2">
        {versions.map((v) => (
          <li key={v.captureId} className="flex min-w-0 items-center gap-3">
            {v.photoId ? (
              // dead-thumb-ok: a small marker beside each checkbox in a confirm dialog; the Versions panel opens them full size.
              <img
                src={`/api/photos/${v.photoId}/thumb`}
                alt=""
                loading="lazy"
                className="h-12 w-12 shrink-0 rounded-control object-cover"
              />
            ) : (
              <span className="h-12 w-12 shrink-0 rounded-control bg-surface-muted" />
            )}
            <Checkbox
              checked={all || selected.has(v.captureId)}
              disabled={all && !v.isGroup}
              onChange={(on) => toggle(v.captureId, on)}
              description={[
                v.fileName,
                v.shown ? t("versions.shownEverywhere") : null,
                v.isGroup ? t("versions.delete.takesAll") : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              labelClassName="min-w-0 wrap-anywhere"
            >
              {names.get(v.captureId)}
            </Checkbox>
          </li>
        ))}
      </ul>
    </div>
  );
}
