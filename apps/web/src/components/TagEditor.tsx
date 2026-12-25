import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPosition } from "../hooks/useAnchoredPosition";
import { matches } from "../lib/keymap";
import { useTranslation } from "react-i18next";
import { IconButton } from "./Button";
import { parseFacetTag } from "@lifer/shared";
import i18n from "../i18n";
import { facetLabel } from "../pages/vehicles/axes";

/** A tag as it reads: a facet tag as "Team: Riverside Lions", a plain tag as stored. Player isn't "Driver" here. */
const tagLabel = (tag: string) => {
  const f = parseFacetTag(tag);
  return f ? `${f.facet === "Player" ? i18n.t("ui.tags.player") : facetLabel(f.facet)}: ${f.value}` : tag;
};

/** A suggestion that adds several tags at once (a Sports roster player). */
export interface TagSuggestion {
  key: string;
  label: string;
  tags: string[];
}

// Tag chips with a free-text input and autocomplete from tags used elsewhere.
export default function TagEditor({
  tags,
  onChange,
  existingTags,
  label,
  compact = false,
  dark = false,
  suggest,
  expand,
  placeholder,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  /** Tags used elsewhere, for autocomplete; omit to disable suggestions. */
  existingTags?: string[];
  label?: string;
  /** Drops the heading and top border, for inline use in a toolbar row. */
  compact?: boolean;
  /** White-on-black styling for Lightbox's fixed black backdrop, which ignores the app theme. */
  dark?: boolean;
  /** Suggestions listed before `existingTags` matches, each adding its own tags. */
  suggest?: (draft: string) => TagSuggestion[];
  /** What typed text becomes when committed; null keeps it as typed. */
  expand?: (typed: string) => string[] | null;
  /** The field's prompt when it adds something other than tags (teams). */
  placeholder?: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  // The suggestion the arrow keys moved to; -1 means Enter commits what's typed.
  const [active, setActive] = useState(-1);
  // Escape drops the half-typed tag; the blur that follows it mustn't save it.
  const discardOnBlur = useRef(false);

  function commitTags(values: string[]) {
    const added = [...new Set(values)].filter((v) => !tags.includes(v));
    if (added.length > 0) onChange([...tags, ...added]);
    setDraft("");
    setSuggestionsOpen(false);
    setActive(-1);
  }

  function commitTag(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return;
    commitTags(expand?.(trimmed) ?? [trimmed]);
  }

  const rich = (draft.trim() && suggest?.(draft)) || [];
  const plain = (
    draft.trim() && existingTags
      ? existingTags.filter((x) => x.toLowerCase().includes(draft.trim().toLowerCase()) && !tags.includes(x))
      : []
  ).slice(0, 6);
  const suggestions: TagSuggestion[] = [...rich, ...plain.map((x) => ({ key: x, label: tagLabel(x), tags: [x] }))];
  const listOpen = suggestionsOpen && suggestions.length > 0;
  const fieldRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // On the top layer, so a dialog body's scroll never clips the suggestions.
  const listStyle = useAnchoredPosition(fieldRef, listRef, listOpen);

  return (
    <div
      className={compact ? "" : `mt-3 border-t pt-3 ${dark ? "border-white/20" : "border-line"}`}
      onClick={(e) => e.stopPropagation()}
    >
      {!compact && (
        <p
          className={`mb-2 text-footnote font-medium uppercase tracking-wide ${dark ? "text-white/60" : "text-muted"}`}
        >
          {label ?? t("ui.tags.label")}
        </p>
      )}
      {/* Centred under the photo in the viewer; left-aligned in menus and dialogs. */}
      <div className={`flex flex-wrap items-center gap-1.5 ${dark ? "justify-center" : ""}`}>
        {tags.map((tag) => (
          <span
            key={tag}
            className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-footnote ${
              dark ? "border-white/30 bg-white/10 text-white" : "border-line bg-surface-muted text-ink"
            }`}
          >
            <span className="min-w-0 break-words">{tagLabel(tag)}</span>
            <IconButton
              tone="plain"
              onClick={() => onChange(tags.filter((other) => other !== tag))}
              className={`h-4! min-w-4! ${dark ? "text-white/70! hover:text-white!" : ""}`}
              aria-label={t("ui.tags.remove", { tag: tagLabel(tag) })}
            >
              ×
            </IconButton>
          </span>
        ))}
        <div ref={fieldRef} className="relative">
          {/* raw-control: the tag field's own borderless input, inside the chip row. */}
          <input
            value={draft}
            onChange={(e) => {
              discardOnBlur.current = false;
              setDraft(e.target.value);
              setSuggestionsOpen(true);
              setActive(-1);
            }}
            onFocus={() => setSuggestionsOpen(true)}
            onKeyDown={(e) => {
              if (listOpen && (matches(e, "listNext") || matches(e, "listPrevious"))) {
                e.preventDefault();
                const step = matches(e, "listNext") ? 1 : -1;
                setActive((i) => Math.max(-1, Math.min(suggestions.length - 1, i + step)));
              } else if (matches(e, "confirm")) {
                e.preventDefault();
                if (listOpen && suggestions[active]) commitTags(suggestions[active].tags);
                else commitTag(draft);
              } else if (matches(e, "close")) {
                discardOnBlur.current = true;
                setDraft("");
                setSuggestionsOpen(false);
              }
            }}
            // Suggestion buttons preventDefault on mousedown, so blur only fires on a real click-away.
            onBlur={() => {
              if (discardOnBlur.current) discardOnBlur.current = false;
              else commitTag(draft);
            }}
            placeholder={placeholder ?? t("ui.tags.add")}
            className={`w-28 rounded-full border border-dashed bg-transparent px-2.5 py-1 text-footnote outline-none ${
              dark
                ? "border-white/30 text-white placeholder:text-white/40 focus:border-white/60"
                : "border-line text-ink focus:border-accent"
            }`}
          />
          {listOpen &&
            createPortal(
              <div
                ref={listRef}
                style={listStyle}
                role="listbox"
                className={`z-50 ${rich.length ? "w-72" : "w-40"} rounded-panel border py-1 shadow-lg ${
                  dark ? "border-white/20 bg-[#1c1e1f]" : "border-line bg-surface"
                }`}
              >
                {suggestions.map((s, i) => (
                  // raw-control: a row of the suggestion list.
                  <button
                    key={s.key}
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    title={s.label}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitTags(s.tags);
                    }}
                    className={`block w-full px-2.5 py-1 text-left text-footnote ${i < rich.length ? "" : "truncate"} ${
                      dark ? "text-white hover:bg-white/10" : "text-ink hover:bg-surface-muted"
                    } ${
                      // design-token: the Lightbox's black backdrop ignores the theme, as the row's hover does
                      i === active ? (dark ? "bg-white/10" : "bg-surface-muted") : ""
                    }`}
                  >
                    {/* Clamped inside the padding, so a third line never peeks through it. */}
                    {i < rich.length ? <span className="line-clamp-2 break-words">{s.label}</span> : s.label}
                  </button>
                ))}
              </div>,
              document.body,
            )}
        </div>
      </div>
    </div>
  );
}
