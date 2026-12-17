import { useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { matches } from "../lib/keymap";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { SEARCH_DEBOUNCE_MS } from "../lib/searchNormalize";
import AddOtherTaxaModal from "./AddOtherTaxaModal";
import CustomSpeciesModal from "./CustomSpeciesModal";
import SpeciesKindTag from "./SpeciesKindTag";
import { ToastContext } from "../hooks/useToast";
import { errorMessage } from "../lib/errorMessage";
import type { SpeciesResult } from "./speciesResult";
import type { ProbableGroup } from "./ProbableGroupText";
import SearchInput from "./SearchInput";
import { useLatest } from "../hooks/useLatest";
import { useServerSetting } from "../pages/settings/useServerSetting";
import Button from "./Button";
import { namePartClass, useSpeciesNameParts } from "../lib/speciesName";
import SpeciesNameText from "./SpeciesNameText";
import { useAnchoredBox } from "../lib/anchoredBox";

export type { SpeciesResult };

/** A hybrid iNaturalist has that isn't in the library yet. */
interface HybridHit {
  inatTaxonId: number;
  scientificName: string;
  commonName: string | null;
}

// Hybrid names have two parts ("little egret x", "garzetta gularis"), so a one-word query never
// asks iNaturalist: that keeps a live lookup off every keystroke.
const looksLikeHybridQuery = (q: string) => q.length >= 4 && /\s|×/.test(q);

type Option =
  { type: "species"; r: SpeciesResult } | { type: "hybrid"; h: HybridHit } | { type: "inat" } | { type: "custom" };

export interface SuggestedSpecies extends SpeciesResult {
  /** Blended image+text match score, 0-1. */
  score: number;
  /** Only on the top suggestion when it clears the margin-over-runner-up rule (embeddings.ts
   *  markConfidence). Use this, not a raw score, to decide on a "no confident match" caption. */
  confident?: boolean;
  /** 0-100: show this, not `Math.round(score * 100)` (see embeddings.ts assignDisplayPercents). */
  matchPercent?: number;
  /** Only on a top suggestion that isn't confident: the genus (else family) the close guesses share. */
  probably?: ProbableGroup;
  /** What it matched on; "keyword_tag" is a species named in the photo's own keywords. */
  source?: string;
}

// Fuzzy species search, recent species when empty. With onSelect it assigns inline (bulk import,
// ID correction); without it, it jumps to the species page. Either way it offers the iNaturalist
// fallback, which with onSelect assigns the added species too.
export default function SpeciesPicker({
  onSelect,
  autoFocus,
  placeholder,
  regionId,
  inline = false,
  anchorRef,
  ariaLabel,
  onCancel,
  addNew = true,
  addCustom = true,
  draft,
}: {
  onSelect?: (r: SpeciesResult) => void;
  autoFocus?: boolean;
  placeholder?: string;
  /** Ranks this region's checklist first. */
  regionId?: string | null;
  /** Full width with the results listed below it rather than dropped over the page, for a dialog. */
  inline?: boolean;
  /** Shows the results as a popover against this element (a card the field sits in), on the
   *  page's top layer, below or above as there's room. The field then fills its container. */
  anchorRef?: RefObject<HTMLElement | null>;
  /** When the placeholder is only an example. */
  ariaLabel?: string;
  /** Leaving without a pick: Escape with nothing typed and no list open, or focus moving away.
   *  For a picker opened in place of something (an import row's species), to put that back. */
  onCancel?: () => void;
  /** Off: the library's species only (picking a species to sit beside). */
  addNew?: boolean;
  /** Off: no new custom entry (moving a custom entry's photos), iNaturalist still offered. */
  addCustom?: boolean;
  /** What was typed, kept by the caller for a picker that can be rebuilt mid-word (an import row
   *  moving to another group as photos arrive). */
  draft?: { get: () => string; set: (query: string) => void };
}) {
  // What it may add besides the library's species.
  const adds = !addNew ? "none" : addCustom ? "all" : "hybrids";
  const { t } = useTranslation();
  const [query, setQuery] = useState(() => draft?.get() ?? "");
  const [results, setResults] = useState<SpeciesResult[]>([]);
  // The query `results` answer, so Enter never picks from an older query's list.
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const anyTaxaSearch = useServerSetting("anyTaxaSearchEnabled", "/settings/any-taxa-search");
  const anyTaxaSearchEnabled = anyTaxaSearch.value ?? false;
  const [otherTaxaModalOpen, setOtherTaxaModalOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  // Tagged with the query they answer, so an older answer never shows under a newer query.
  const [hybrids, setHybrids] = useState<{ query: string; hits: HybridHit[] }>({ query: "", hits: [] });
  // Optional: the picker also renders in places (and tests) without the app's toasts.
  const toast = useContext(ToastContext);
  // Read by the blur timer: moving focus into the iNaturalist or custom dialog isn't leaving the picker.
  const otherTaxaOpenRef = useLatest(otherTaxaModalOpen || customOpen);
  const onCancelRef = useLatest(onCancel);
  const rootRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const listId = useId();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Enter pressed before the current query's results arrived: pick the top one when they do.
  const enterPendingRef = useRef(false);
  const onSelectRef = useLatest(onSelect);

  function fetchResults(q: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const params = new URLSearchParams({ q });
    if (regionId) params.set("regionId", regionId);
    api
      .get<{ results: SpeciesResult[] }>(`/species?${params}`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setResults(res.results);
        setResultsFor(q);
        setHighlighted(0);
        if (enterPendingRef.current) {
          enterPendingRef.current = false;
          if (res.results[0]) selectResult(res.results[0]);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) enterPendingRef.current = false;
      });
  }
  const fetchRef = useLatest(fetchResults);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    debounceRef.current = setTimeout(() => fetchRef.current(q), SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, regionId, fetchRef]);

  useEffect(() => {
    const q = query.trim();
    if (adds === "none" || !looksLikeHybridQuery(q)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .get<{ results: HybridHit[] }>(`/species/hybrid-search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        })
        .then((res) => setHybrids({ query: q, hits: res.results }))
        // Offline or iNaturalist down: the library's own results still stand.
        .catch(() => {});
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, adds]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    },
    [],
  );

  const trimmed = query.trim();
  const showInatRow = adds !== "none" && anyTaxaSearchEnabled && trimmed.length >= 2;
  // Ones already in the library show as its own results.
  const known = new Set(results.map((r) => r.inat_taxon_id));
  const hybridHits = hybrids.query === trimmed ? hybrids.hits.filter((h) => !known.has(h.inatTaxonId)) : [];
  const options: Option[] = [
    ...results.map((r) => ({ type: "species" as const, r })),
    ...hybridHits.map((h) => ({ type: "hybrid" as const, h })),
    ...(showInatRow ? [{ type: "inat" as const }] : []),
    ...(adds === "all" && trimmed.length >= 2 ? [{ type: "custom" as const }] : []),
  ];
  const optionCount = options.length;
  // Clamped so a shorter result list never leaves the highlight past the end.
  const active = optionCount === 0 ? -1 : Math.min(Math.max(highlighted, 0), optionCount - 1);
  const listOpen = (inline || open) && optionCount > 0;
  // With iNaturalist search on, its row already covers an empty result.
  const noMatch =
    (inline || open) &&
    !anyTaxaSearchEnabled &&
    trimmed.length >= 2 &&
    resultsFor === trimmed &&
    !results.length &&
    !hybridHits.length;

  function selectResult(r: SpeciesResult) {
    setOpen(false);
    setQuery("");
    const select = onSelectRef.current;
    if (select) select(r);
    else navigate(`/species/${r.id}${regionId ? `?regionId=${encodeURIComponent(regionId)}` : ""}`);
  }

  // The hybrid becomes its own entry in its parents' group, then is picked like any species.
  async function pickHybrid(h: HybridHit) {
    setOpen(false);
    try {
      const res = await api.post<{ speciesId: string }>("/species/hybrid", { inatTaxonId: h.inatTaxonId });
      selectResult({
        id: res.speciesId,
        scientific_name: h.scientificName,
        common_name: h.commonName,
        inat_taxon_id: h.inatTaxonId,
        kind: "hybrid",
      });
    } catch (err) {
      toast?.error(errorMessage(err, t("species.picker.hybridFailed")));
    }
  }

  function choose(option: Option) {
    if (option.type === "species") selectResult(option.r);
    else if (option.type === "hybrid") void pickHybrid(option.h);
    else if (option.type === "inat") openInatSearch();
    else {
      setOpen(false);
      setCustomOpen(true);
    }
  }

  function openInatSearch() {
    setOpen(false);
    setOtherTaxaModalOpen(true);
  }

  // The search is a live lookup on iNaturalist, so it's opt-in; asking for it here opts in, and
  // the search opens with what was typed, without leaving the page (an import's rows stay).
  async function turnOnInatSearch() {
    await anyTaxaSearch.save(true);
    openInatSearch();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (matches(e, "listNext")) {
      e.preventDefault();
      setOpen(true);
      if (optionCount > 0) setHighlighted((active + 1) % optionCount);
    } else if (matches(e, "listPrevious")) {
      e.preventDefault();
      if (optionCount > 0) setHighlighted((active - 1 + optionCount) % optionCount);
    } else if (matches(e, "choose")) {
      e.preventDefault();
      if (resultsFor !== query.trim()) {
        // Results are still for an older query: fetch now and pick the top match on arrival.
        enterPendingRef.current = true;
        if (debounceRef.current) clearTimeout(debounceRef.current);
        fetchResults(query.trim());
        return;
      }
      if (options[active]) choose(options[active]);
    } else if (matches(e, "close") && listOpen && !inline) {
      // Close just the suggestions, not an enclosing dialog too. Inline, the list is the dialog's
      // content, so Escape closes the dialog.
      e.preventDefault();
      setOpen(false);
    } else if (matches(e, "close") && onCancel && !listOpen && !query) {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  }

  const optionId = (i: number) => `${listId}-opt-${i}`;

  // Anchored, the list or the no-match note floats on the page's top layer against the anchor.
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverBox = useAnchoredBox(!!anchorRef && (listOpen || noMatch), anchorRef, popoverRef);
  const popover = (content: ReactNode) =>
    !anchorRef || !content
      ? content
      : createPortal(
          <div
            ref={popoverRef}
            data-species-popover
            style={popoverBox ?? { visibility: "hidden" }}
            // Keeps focus in the field, so its blur doesn't close the list before a pick.
            onMouseDown={(e) => e.preventDefault()}
            className="fixed z-50 flex flex-col overflow-hidden rounded-panel shadow-lg"
          >
            {content}
          </div>,
          document.body,
        );

  return (
    <div ref={rootRef} className={inline || anchorRef ? "w-full" : "relative w-64"}>
      <SearchInput
        value={query}
        onChange={(v) => {
          setQuery(v);
          draft?.set(v);
          setOpen(true);
        }}
        placeholder={placeholder ?? t("species.picker.placeholder")}
        autoFocus={autoFocus}
        aria-label={ariaLabel ?? placeholder ?? t("species.picker.label")}
        onFocus={() => {
          if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
          setOpen(true);
        }}
        onBlur={() => {
          blurTimerRef.current = setTimeout(() => {
            setOpen(false);
            // Still inside (the iNaturalist link, its dialog) isn't leaving.
            const focus = document.activeElement;
            const inside = rootRef.current?.contains(focus) || popoverRef.current?.contains(focus);
            if (!inside && !otherTaxaOpenRef.current) onCancelRef.current?.();
          }, 100);
        }}
        onKeyDown={handleKeyDown}
        inputProps={{
          role: "combobox",
          autoComplete: "off",
          spellCheck: false,
          "aria-autocomplete": "list",
          "aria-expanded": listOpen,
          "aria-controls": listId,
          "aria-activedescendant": listOpen && active >= 0 ? optionId(active) : undefined,
        }}
      />
      {popover(
        (listOpen || noMatch) && (
          <div
            className={`flex w-full flex-col overflow-hidden rounded-panel border border-line bg-surface ${
              inline ? "mt-2" : anchorRef ? "min-h-0" : "absolute z-10 mt-1 shadow-lg"
            }`}
          >
            {noMatch && (
              <div className="border-b border-line px-3 py-2 text-callout text-muted">
                <p>{t("species.picker.noMatch")}</p>
                {adds !== "none" && (
                  <Button
                    variant="link"
                    size="sm"
                    loading={anyTaxaSearch.saving}
                    tooltip={{ label: t("import.invertebrate.searchOptIn") }}
                    onClick={() => void turnOnInatSearch()}
                    // Keeps focus so the blur timer doesn't close this before the click lands.
                    onMouseDown={(e) => e.preventDefault()}
                    className="mt-1 underline"
                  >
                    {t("species.picker.turnOnInaturalist")}
                  </Button>
                )}
                {anyTaxaSearch.error && <p className="mt-1 text-footnote">{anyTaxaSearch.error}</p>}
              </div>
            )}
            {listOpen && (
              <ul
                id={listId}
                role="listbox"
                aria-label={t("species.picker.listLabel")}
                className={`w-full overflow-y-auto ${inline ? "max-h-80" : anchorRef ? "min-h-0" : "max-h-72"}`}
              >
                {options.map((option, i) => (
                  <li
                    key={
                      option.type === "species"
                        ? option.r.id
                        : option.type === "hybrid"
                          ? `hybrid-${option.h.inatTaxonId}`
                          : option.type
                    }
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      choose(option);
                    }}
                    onMouseEnter={() => setHighlighted(i)}
                    className={`cursor-pointer px-3 py-2 text-left text-callout wrap-anywhere ${
                      option.type === "inat" || option.type === "custom" ? "text-accent" : ""
                    } ${i === active ? "bg-surface-muted" : ""}`}
                  >
                    {option.type === "species" || option.type === "hybrid" ? (
                      <OptionName
                        names={
                          option.type === "species"
                            ? option.r
                            : { scientific_name: option.h.scientificName, common_name: option.h.commonName }
                        }
                        kind={option.type === "species" ? option.r.kind : "hybrid"}
                      />
                    ) : option.type === "inat" ? (
                      results.length === 0 ? (
                        t("species.picker.searchInaturalistNoMatch", { query })
                      ) : (
                        t("species.picker.searchInaturalist")
                      )
                    ) : (
                      t("species.picker.addCustom", { query: trimmed })
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ),
      )}
      {customOpen && (
        <CustomSpeciesModal
          initialName={trimmed}
          onClose={() => setCustomOpen(false)}
          onCreated={(species) => selectResult(species)}
        />
      )}
      {otherTaxaModalOpen && (
        <AddOtherTaxaModal
          initialQuery={query}
          initialRegionId={regionId}
          onAdded={onSelect ? selectResult : undefined}
          onClose={() => {
            setOtherTaxaModalOpen(false);
            setQuery("");
          }}
        />
      )}
    </div>
  );
}

/** A result's name, the other name muted beside it, then its Hybrid or Custom tag. */
function OptionName({ names, kind }: { names: SpeciesResult | Omit<SpeciesResult, "id">; kind?: string | null }) {
  const speciesNameParts = useSpeciesNameParts();
  const { primary, secondary } = speciesNameParts(names);
  return (
    <>
      <span className={`font-medium text-ink ${namePartClass(primary)}`}>{primary.text}</span>
      {secondary.length > 0 && (
        <>
          {" "}
          <span className="text-muted">
            <SpeciesNameText parts={secondary} />
          </span>
        </>
      )}
      <SpeciesKindTag kind={kind} className="ml-1.5" />
    </>
  );
}
