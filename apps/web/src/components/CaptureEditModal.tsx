import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath } from "../api/client";
import { formatPercent } from "../lib/format";
import { ignore } from "../lib/ignore";
import { useSpeciesName } from "../lib/speciesName";
import Button from "./Button";
import ImportCompareView from "./importReview/ImportCompareView";
import type { PercentBox } from "./importReview/useImportReview";
import Modal from "./Modal";
import ProbableGroupText from "./ProbableGroupText";
import TagEditor from "./TagEditor";
import SpeciesPicker, { type SpeciesResult, type SuggestedSpecies } from "./SpeciesPicker";

/** What the dialogs read from the photo; pages map their own row shape to this. */
export interface EditedCapture {
  /** Lets "Correct the ID" offer the photo's likeliest other species. */
  captureId?: string;
  tags: string[];
  locationLabel?: string | null;
  regionId?: string | null;
}

export type CaptureEdit = "reassign" | "tagSpecies" | "tags";

// A photo menu's longer edits, each in its own dialog so the menu stays a plain list of actions. A
// page passes the handlers for the edits its menu offers.
export default function CaptureEditModal({
  edit,
  capture,
  onClose,
  onReassign,
  onNotWildlife,
  onTagSpecies,
  tagOptions,
  onTagsChange,
  scope,
}: {
  edit: CaptureEdit;
  /** The viewer's "Apply to all photos in this burst" checkbox, for Correct the ID. */
  scope?: ReactNode;
  capture: EditedCapture;
  tagOptions: string[];
  /** Tags save as they're added or removed, like everywhere else tags are edited. */
  onTagsChange: (tags: string[]) => void;
  onClose: () => void;
  onReassign: (species: SpeciesResult) => void;
  /** Correct the ID's way out when the photo shows no wildlife at all. */
  onNotWildlife?: () => void;
  onTagSpecies?: (speciesId: string) => void;
}) {
  const { t } = useTranslation();
  if (edit === "tags")
    return (
      <Modal
        open
        onClose={onClose}
        title={t("captureEdit.tags")}
        footer={
          <Button variant="secondary" onClick={onClose}>
            {t("common.done")}
          </Button>
        }
      >
        <TagEditor compact tags={capture.tags} existingTags={tagOptions} onChange={onTagsChange} />
      </Modal>
    );
  const reassign = edit === "reassign";
  return (
    <Modal
      open
      onClose={onClose}
      title={reassign ? t("captureEdit.reassign.title") : t("captureEdit.tagSpecies.title")}
      footerStart={
        reassign &&
        onNotWildlife && (
          <Button
            variant="secondary"
            onClick={() => {
              onNotWildlife();
              onClose();
            }}
          >
            {t("captureEdit.notWildlife")}
          </Button>
        )
      }
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      }
    >
      <p className="mb-3 text-callout text-muted">
        {reassign ? t("captureEdit.reassign.description") : t("captureEdit.tagSpecies.description")}
      </p>
      {reassign && scope && <div className="mb-3">{scope}</div>}
      {capture.captureId && (
        <LikelySpecies
          captureId={capture.captureId}
          regionId={capture.regionId ?? null}
          withCurrent={reassign}
          onSelect={(s) => {
            if (reassign) onReassign(s);
            else onTagSpecies?.(s.id);
            onClose();
          }}
          onKeep={onClose}
        />
      )}
      <SpeciesPicker
        autoFocus
        inline
        placeholder={t("captureEdit.searchSpecies")}
        onSelect={(s) => {
          if (reassign) onReassign(s);
          else onTagSpecies?.(s.id);
          onClose();
        }}
      />
    </Modal>
  );
}

type ShownPhoto = { id: string; speciesId: string; commonName: string | null; scientificName: string };

// The photo's likeliest species, from the vector stored at import. Compare opens the import's
// side-by-side view on the photo and these species, where the user can also choose the animal to
// match. Correcting the ID, the current species is there too, to compare against.
function LikelySpecies({
  captureId,
  regionId,
  withCurrent,
  onSelect,
  onKeep,
}: {
  captureId: string;
  regionId: string | null;
  withCurrent: boolean;
  onSelect: (s: SpeciesResult) => void;
  /** Compare confirmed the current species: nothing to change. */
  onKeep: () => void;
}) {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  const [suggestions, setSuggestions] = useState<SuggestedSpecies[]>([]);
  const [photo, setPhoto] = useState<ShownPhoto | null>(null);
  const [comparing, setComparing] = useState(false);
  // Matches on an animal chosen in compare, replacing the whole-photo ones until it's reset.
  // The current species scored like the suggestions, when it's a candidate.
  const [currentScore, setCurrentScore] = useState<SuggestedSpecies | null>(null);
  const [chosen, setChosen] = useState<{
    box: PercentBox;
    suggestions: SuggestedSpecies[];
    current: SuggestedSpecies | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api
      .get(apiPath("/captures/{id}/suggestions", { id: captureId }), { signal: controller.signal })
      .then((res) => {
        setSuggestions(res.suggestions);
        setCurrentScore(res.current ?? null);
        setPhoto(res.photo ?? null);
      })
      // Optional: the search below still works.
      .catch(ignore("Couldn't load species suggestions"));
    return () => controller.abort();
  }, [captureId]);
  if (suggestions.length === 0 && !photo) return null;

  // First, as the choice to beat, with its own match percent when it has one.
  const current: SuggestedSpecies | null =
    withCurrent && photo
      ? ((chosen ? chosen.current : currentScore) ?? {
          id: photo.speciesId,
          common_name: photo.commonName,
          scientific_name: photo.scientificName,
          score: 0,
        })
      : null;
  // Every choice stays on offer, even beside a confident top match.
  const candidates = [
    ...(current ? [current] : []),
    ...(chosen?.suggestions ?? suggestions).filter((s) => s.id !== current?.id).map(({ confident: _, ...s }) => s),
  ];
  async function identifyAnimal(_row: unknown, box: PercentBox | null) {
    if (!box) return setChosen(null);
    const res = await api.post(apiPath("/captures/{id}/identify-animal", { id: captureId }), {
      box,
      withCurrent,
    });
    setChosen({ box, suggestions: res.suggestions, current: res.current ?? null });
  }

  return (
    <div className="mb-3">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <p className="text-footnote font-medium text-muted">{t("captureEdit.couldAlsoBe")}</p>
        {photo && (
          <Button
            variant="link"
            size="sm"
            onClick={() => setComparing(true)}
            tooltip={{ label: t("import.review.compareTip") }}
          >
            {t("import.review.compare")}
          </Button>
        )}
      </div>
      {suggestions[0]?.probably && (
        <p className="mb-1 text-footnote text-muted wrap-anywhere">
          <ProbableGroupText group={suggestions[0].probably} />
        </p>
      )}
      {suggestions.length > 0 && (
        <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line">
          {suggestions.map((s) => (
            <li key={s.id}>
              {/* raw-control: a row of the suggestion list. */}
              <button
                type="button"
                onClick={() => onSelect(s)}
                className="flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left text-callout hover:bg-surface-muted focus-visible:outline-offset-[-2px]"
              >
                <span className="truncate text-ink">
                  {speciesName({ commonName: s.common_name, scientificName: s.scientific_name })}
                </span>
                {s.matchPercent != null && (
                  <span className="shrink-0 text-footnote text-muted">
                    {t("species.suggestion.match", { percent: formatPercent(s.matchPercent / 100) })}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {comparing && photo && (
        <ImportCompareView
          rows={[
            {
              key: captureId,
              speciesId: null,
              speciesLabel: null,
              suggestions: candidates,
              chosenBox: chosen?.box ?? null,
            },
          ]}
          target={{ key: captureId, group: null }}
          regionId={regionId}
          photoUrl={() => `/api/photos/${photo.id}/display`}
          nameOf={() => speciesName(photo)}
          noteOf={(s) => (s.id === current?.id ? t("captureEdit.yourId") : undefined)}
          identifyAnimal={identifyAnimal}
          onConfirm={(_, species) => (species.id === current?.id ? onKeep() : onSelect(species))}
          onClose={() => setComparing(false)}
        />
      )}
    </div>
  );
}
