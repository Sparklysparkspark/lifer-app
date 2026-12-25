// One photo an import set aside because it couldn't settle its species (none, or several), shown in
// Review like a sighting: the photo large, why, the species it could be, Compare, or any species.
// The file isn't in Lifer yet; picking a species imports it.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import InlineSpinner from "../../components/InlineSpinner";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import FolderPath from "../../components/FolderPath";
import SpeciesPicker from "../../components/SpeciesPicker";
import { useLightbox } from "../../components/Lightbox";
import { formatNumber } from "../../lib/format";
import { shortcutLabel } from "../../lib/keymap";
import { useSpeciesName } from "../../lib/speciesName";
import {
  fileNameOf,
  folderOf,
  optionsOf,
  previewUrl,
  useWhySetAside,
  ADD_COPY,
  type AddMode,
  type SetAsideFile,
  type SetAsideOption,
} from "./setAside";

export default function SetAsideItem({
  file,
  groupSize,
  allInGroup,
  onAllInGroup,
  onImport,
  onCompare,
  onNotSure,
  onIgnore,
  onIgnoreFolder,
  onAddToMode,
  position,
  total,
}: {
  file: SetAsideFile;
  /** Photos set aside like this one in its folder, itself included. */
  groupSize: number;
  allInGroup: boolean;
  onAllInGroup: (all: boolean) => void;
  onImport: (option: SetAsideOption) => void;
  onCompare: () => void;
  onNotSure: () => void;
  onIgnore: () => void;
  /** Ignores the photo's whole folder and its subfolders. */
  onIgnoreFolder: () => void;
  /** One button per mode that's on (General, Vehicles). */
  onAddToMode?: { modes: AddMode[]; add: (mode: AddMode) => void };
  position: number;
  total: number;
}) {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  const why = useWhySetAside();
  const viewer = useLightbox();
  const name = fileNameOf(file.path);
  const options = optionsOf(file);
  const count = allInGroup ? groupSize : 1;
  const optionName = (o: SetAsideOption) => speciesName(o.kind === "species" ? o.species : o.suggestion);

  // Per photo: loaded, or why it couldn't be shown (the server's reason, read once the image fails).
  const [shown, setShown] = useState<Record<string, "loaded" | { failed: string | null }>>({});
  function failed(id: string, url: string) {
    setShown((s) => ({ ...s, [id]: { failed: null } }));
    void fetch(url)
      .then((r) => (r.ok ? null : r.json()))
      .then((body: { error?: string } | null) => setShown((s) => ({ ...s, [id]: { failed: body?.error ?? null } })))
      .catch(() => {});
  }
  return (
    <section aria-label={name} className="flex min-w-0 flex-1 flex-col gap-4">
      {/* Fixed frame, letterboxed, as for a sighting. Opens full size. */}
      {/* raw-control: the whole frame is the button that opens the viewer. */}
      <button
        type="button"
        aria-label={t("settings.reimport.review.openPreview", { file: name })}
        onClick={() => viewer.open([{ url: previewUrl(file), caption: file.path }], 0)}
        className="flex h-[55vh] min-h-64 cursor-zoom-in items-center justify-center overflow-hidden rounded-panel bg-surround focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {typeof shown[file.id] === "object" ? (
          <span className="max-w-prose px-6 text-callout text-muted">
            {(shown[file.id] as { failed: string | null }).failed ?? t("review.setAside.previewFailed")}
          </span>
        ) : (
          <>
            {/* A RAW's preview is read from the file, which takes a moment. */}
            {shown[file.id] !== "loaded" && <InlineSpinner size="md" label={t("review.setAside.previewLoading")} />}
            <img
              key={file.id}
              src={previewUrl(file)}
              alt=""
              className={`max-h-full max-w-full object-contain ${shown[file.id] === "loaded" ? "" : "hidden"}`}
              onLoad={() => setShown((s) => ({ ...s, [file.id]: "loaded" }))}
              onError={() => failed(file.id, previewUrl(file))}
            />
          </>
        )}
      </button>
      {viewer.node}

      <div className="flex flex-col gap-3">
        <div className="min-w-0">
          <h2 className="text-title-2 font-semibold text-ink [overflow-wrap:anywhere]">{name}</h2>
          <FolderPath path={folderOf(file.path)} className="text-callout" />
        </div>
        <p className="text-callout text-muted wrap-anywhere">{why(file)}</p>
        {groupSize > 1 && (
          <Checkbox checked={allInGroup} onChange={onAllInGroup}>
            {t("review.setAside.allLikeThis", { count: groupSize, formatted: formatNumber(groupSize) })}
          </Checkbox>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {options.map((o, i) => (
            <Button
              key={o.kind === "species" ? o.species.id : o.suggestion.inatTaxonId}
              variant={options.length === 1 ? "primary" : "secondary"}
              onClick={() => onImport(o)}
              tooltip={{ label: t("review.setAside.importAs", { count, species: optionName(o) }) }}
              className="max-w-full"
            >
              <span className="truncate">{t("review.setAside.option", { n: i + 1, name: optionName(o) })}</span>
            </Button>
          ))}
          <Button variant="secondary" onClick={onCompare}>
            {t("import.review.compare")}
          </Button>
          <Button variant="ghost" onClick={onNotSure}>
            {t("review.notSure")}
          </Button>
          {onAddToMode?.modes.map((mode) => (
            <Button key={mode} variant="ghost" onClick={() => onAddToMode.add(mode)}>
              {t(ADD_COPY[mode].one)}
            </Button>
          ))}
          <Button variant="ghost" onClick={onIgnore}>
            {count > 1 ? t("settings.reimport.setAside.ignoreAll", { count }) : t("settings.reimport.review.ignore")}
          </Button>
          <Button variant="ghost" onClick={onIgnoreFolder}>
            {t("review.folders.ignoreThis")}
          </Button>
        </div>
        <div className="w-72 max-w-full">
          <SpeciesPicker
            key={file.id}
            ariaLabel={t("review.otherSpecies")}
            placeholder={t("import.rows.typeSpecies")}
            onSelect={(r) =>
              onImport({
                kind: "species",
                species: { id: r.id, scientificName: r.scientific_name, commonName: r.common_name },
              })
            }
          />
        </div>
        <p className="text-footnote text-muted">
          {t("review.setAside.keys", {
            compare: shortcutLabel("compareImport"),
            notSure: shortcutLabel("reviewNotSure"),
            position,
            total: formatNumber(total),
          })}
        </p>
      </div>
    </section>
  );
}
