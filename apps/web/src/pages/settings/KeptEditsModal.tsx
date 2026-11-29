import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import Modal from "../../components/Modal";

export interface KeptEdit {
  captureId: string;
  file: string;
  fields: Array<{
    field: "title" | "headline" | "caption" | "keywords";
    current: string | string[];
    wanted: string | string[];
  }>;
}

const text = (v: string | string[]) => (Array.isArray(v) ? v.join(", ") : v);

// The photos Apply left as they were because someone edited a field in another app: what each says
// now beside what Lifer would write, so the user can have Lifer write over the ones they tick.
// Literal keys, so the translation check can see every one.
const FIELD_LABEL = {
  title: "settings.metadata.templates.fields.title",
  headline: "settings.metadata.templates.fields.headline",
  caption: "settings.metadata.templates.fields.caption",
  keywords: "settings.metadata.templates.fields.keywords",
} as const;

export default function KeptEditsModal({
  edits,
  total,
  onClose,
  onOverwrite,
}: {
  edits: KeptEdit[];
  /** Every photo that kept an edit; the list may hold only the first few hundred. */
  total: number;
  onClose: () => void;
  onOverwrite: (captureIds: string[]) => void;
}) {
  const { t } = useTranslation();
  // One entry per photo, its files (a JPG and its RAW's sidecar) together.
  const photos = [
    ...new Map(edits.map((e) => [e.captureId, edits.filter((o) => o.captureId === e.captureId)])).entries(),
  ];
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(photos.map(([id]) => id)));
  const toggle = (id: string, on: boolean) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={t("settings.metadata.keptEdits.title")}
      description={t("settings.metadata.keptEdits.description")}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("settings.metadata.keptEdits.keep")}
          </Button>
          <Button size="sm" disabled={chosen.size === 0} onClick={() => onOverwrite([...chosen])}>
            {t("settings.metadata.keptEdits.overwrite", { count: chosen.size })}
          </Button>
        </>
      }
    >
      {total > photos.length && (
        <p className="mb-3 text-footnote text-muted">
          {t("settings.metadata.keptEdits.firstOnly", { count: photos.length })}
        </p>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line">
        {photos.map(([id, files]) => (
          <li key={id} className="px-3 py-2">
            <Checkbox checked={chosen.has(id)} onChange={(on) => toggle(id, on)}>
              <span className="wrap-anywhere">{files.map((f) => f.file).join(", ")}</span>
            </Checkbox>
            <dl className="mt-1 space-y-1 pl-7 text-footnote">
              {files
                .flatMap((f) => f.fields)
                .filter((v, i, all) => all.findIndex((o) => o.field === v.field) === i)
                .map((v) => (
                  <div key={v.field}>
                    <dt className="font-medium text-ink">
                      {t(FIELD_LABEL[v.field as keyof typeof FIELD_LABEL] ?? FIELD_LABEL.caption)}
                    </dt>
                    <dd className="line-clamp-3 text-muted wrap-anywhere" title={text(v.current)}>
                      {t("settings.metadata.keptEdits.now", {
                        value: text(v.current) || t("settings.metadata.keptEdits.empty"),
                      })}
                    </dd>
                    <dd className="line-clamp-3 text-muted wrap-anywhere" title={text(v.wanted)}>
                      {t("settings.metadata.keptEdits.wanted", { value: text(v.wanted) })}
                    </dd>
                  </div>
                ))}
            </dl>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
