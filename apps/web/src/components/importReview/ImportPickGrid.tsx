import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import MasonryGrid from "../MasonryGrid";
import PhotoTile from "../PhotoTile";
import Button, { IconButton } from "../Button";
import MagnifierIcon from "../MagnifierIcon";
import Lightbox, { type LightboxSlide } from "../Lightbox";
import { SelectionBar } from "../SelectionActionRow";
import { useSelectMode } from "../../hooks/useSelectMode";
import { useLatest } from "../../hooks/useLatest";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import { matches, shortcutLabel } from "../../lib/keymap";
import { OVERLAY_REVEAL } from "../../lib/buttonClasses";
import { formatNumber } from "../../lib/format";
import { useFileThumb } from "../../lib/fileThumb";
import { photoFormatOf, isVideoFile } from "../../lib/photoFormats";
import { isRawFile } from "../../lib/rawExtensions";
import { folderFileUrl } from "../../lib/knownFiles";
import type { PickFile, PickItem } from "../../lib/pickSession";

const TILE_WIDTH = 180;
const NOOP = () => {};

const isVideo = (f: PickFile) => isVideoFile({ name: f.name, type: f.file?.type ?? "" });

/** The viewer's slide for a tile: a folder's file from the local API's large preview (never read
 *  into the page), a file the browser holds by an object URL the caller revokes. */
function pickSlide(item: PickItem, caption: string): LightboxSlide {
  const { shown } = item;
  const video = isVideo(shown);
  if (shown.path) {
    return video
      ? { url: folderFileUrl(shown.path, "small"), videoUrl: folderFileUrl(shown.path, "file"), caption }
      : { url: folderFileUrl(shown.path, "large"), thumbUrl: folderFileUrl(shown.path, "small"), caption };
  }
  const url = shown.file ? URL.createObjectURL(shown.file) : "";
  return video ? { url, videoUrl: url, caption } : { url, noPreview: isRawFile(shown.name), caption };
}

const PickTile = memo(function PickTile({
  item,
  index,
  selected,
  aspectRatio,
  onToggle,
  onDragStart,
  onDragEnter,
  onPreview,
}: {
  item: PickItem;
  index: number;
  selected: boolean;
  aspectRatio: number;
  onToggle: (key: string, index: number, shift: boolean) => void;
  onDragStart: (index: number) => void;
  onDragEnter: (index: number) => void;
  onPreview: (index: number) => void;
}) {
  const { t } = useTranslation();
  const { shown, raw } = item;
  const kind = { name: shown.name, type: shown.file?.type ?? "" };
  const video = isVideoFile(kind);
  // A folder's file is shown from its own preview by the local API; a picked file, here.
  const made = useFileThumb(shown.path ? null : shown.file);
  const src = shown.path ? (video ? null : folderFileUrl(shown.path, "small")) : made;
  const format = isRawFile(shown.name) ? "RAW" : video ? t("import.pick.video") : (photoFormatOf(kind) ?? "");
  return (
    <div data-pick-index={index} onDoubleClick={() => onPreview(index)}>
      <PhotoTile
        photoId={null}
        src={src ?? null}
        placeholderLabel={format}
        alt={shown.name}
        aspectRatio={aspectRatio}
        selectMode
        selected={selected}
        onOpen={NOOP}
        onToggleSelect={(shift) => onToggle(item.key, index, shift)}
        onDragSelectStart={() => onDragStart(index)}
        onDragSelectEnter={() => onDragEnter(index)}
        menuOpen={false}
        onToggleMenu={NOOP}
        actions={
          // The same Preview pill as the iNaturalist cards.
          <IconButton
            tone="overlay"
            aria-label={t("import.pick.preview", { name: shown.name })}
            tooltip={{ label: t("import.pick.review"), shortcut: shortcutLabel("peek") }}
            // Not a drag-select start: the tile's own mousedown would take it.
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => onPreview(index)}
            className={OVERLAY_REVEAL}
          >
            <MagnifierIcon />
          </IconButton>
        }
        label={
          <p className="mt-1 truncate text-caption text-muted" title={shown.name}>
            {raw ? t("import.pick.withRaw", { name: shown.name }) : shown.name}
          </p>
        }
      />
    </div>
  );
});

/** Pick photos first: a folder's photos as a grid, nothing matched yet. Click, shift-click or drag
 *  to tick them, or review them full size one at a time; Match sends only those into the review
 *  below. */
export default function ImportPickGrid({
  items,
  initialSelected,
  onSelectionChange,
  onMatch,
  onClear,
}: {
  items: PickItem[];
  initialSelected: ReadonlySet<string>;
  onSelectionChange: (selected: Set<string>) => void;
  onMatch: (items: PickItem[]) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const select = useSelectMode(items, (i) => i.key, true, { pruneToItems: true });
  const { selectedIds, setSelectedIds, toggle, dragPreviewIds, dragProps } = select;
  // The session's earlier ticks come back once.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    if (initialSelected.size > 0) setSelectedIds(new Set(initialSelected));
  }, [initialSelected, setSelectedIds]);
  const changed = useLatest(onSelectionChange);
  useEffect(() => changed.current(selectedIds), [selectedIds, changed]);

  const indexOf = useMemo(() => new Map(items.map((item, i) => [item.key, i])), [items]);
  const count = selectedIds.size;
  const match = () => onMatch(items.filter((i) => selectedIds.has(i.key)));
  const selectAll = () => setSelectedIds(new Set(items.map((i) => i.key)));
  const selectNone = () => setSelectedIds(new Set());

  // The full-size review: the tile last clicked or focused is where it opens and where it closes to.
  const [viewing, setViewing] = useState<number | null>(null);
  const cursor = useRef(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const open = useCallback((index: number) => {
    cursor.current = index;
    setViewing(index);
  }, []);
  const viewerOpen = viewing !== null;
  const slides = useMemo(
    () =>
      viewerOpen
        ? items.map((i) => pickSlide(i, i.raw ? t("import.pick.withRaw", { name: i.shown.name }) : i.shown.name))
        : [],
    [items, viewerOpen, t],
  );
  useEffect(
    () => () => {
      for (const s of slides) if (s.url.startsWith("blob:")) URL.revokeObjectURL(s.url);
    },
    [slides],
  );
  function close() {
    const at = Math.min(viewing ?? cursor.current, items.length - 1);
    cursor.current = at;
    setViewing(null);
    // shortcut: the grid only mounts rows near the view, so it scrolls there by proportion first;
    // exact if MasonryGrid ever exposes row offsets.
    requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      const find = () => scroller?.querySelector<HTMLElement>(`[data-pick-index="${at}"] button`);
      if (scroller && !find()) scroller.scrollTop = (scroller.scrollHeight * at) / Math.max(items.length, 1);
      requestAnimationFrame(() => {
        const tile = find();
        tile?.scrollIntoView({ block: "nearest" });
        tile?.focus({ preventScroll: true });
      });
    });
  }
  // Pick and Skip go on to the next photo; the last one stays put.
  function flag(picked: boolean, advance: boolean) {
    if (viewing === null) return;
    const key = items[viewing]?.key;
    if (!key) return;
    setSelectedIds((prev) => {
      if (prev.has(key) === picked) return prev;
      const next = new Set(prev);
      if (picked) next.add(key);
      else next.delete(key);
      return next;
    });
    if (advance) setViewing(Math.min(viewing + 1, items.length - 1));
  }
  useKeyboardShortcuts(
    {
      flagPick: () => flag(true, true),
      flagReject: () => flag(false, true),
      flagClear: () => flag(false, false),
      // Quick Look: Space closes what it opened. On a video it plays and pauses instead.
      peek: (e) => {
        if (viewing === null || slides[viewing]?.videoUrl) return;
        e.preventDefault();
        close();
      },
    },
    { enabled: viewerOpen },
  );

  return (
    <>
      <section
        aria-label={t("import.pick.title")}
        className="overflow-hidden rounded-panel border border-line"
        // Mod+A and Mod+Shift+A, as in the Gallery; Enter matches what's ticked; Space looks at
        // the tile in focus full size, never toggling it.
        onFocus={(e) => {
          const at = (e.target as HTMLElement).closest("[data-pick-index]")?.getAttribute("data-pick-index");
          if (at != null) cursor.current = Number(at);
        }}
        onMouseDown={(e) => {
          const at = (e.target as HTMLElement).closest("[data-pick-index]")?.getAttribute("data-pick-index");
          if (at != null) cursor.current = Number(at);
        }}
        onKeyDown={(e) => {
          const target = e.target as HTMLElement;
          if (matches(e, "selectAll")) {
            e.preventDefault();
            selectAll();
          } else if (matches(e, "selectNone")) {
            e.preventDefault();
            selectNone();
          } else if (matches(e, "confirm") && count > 0 && target === e.currentTarget) {
            e.preventDefault();
            match();
          } else if (matches(e, "peek") && (target === e.currentTarget || scrollerRef.current?.contains(target))) {
            e.preventDefault();
            const at = target.closest("[data-pick-index]")?.getAttribute("data-pick-index");
            open(at != null ? Number(at) : Math.min(cursor.current, items.length - 1));
          }
        }}
        tabIndex={-1}
      >
        <SelectionBar
          count={count}
          total={items.length}
          onSelectAll={selectAll}
          onDeselectAll={selectNone}
          emptyText={t("import.pick.empty", { count: items.length, formatted: formatNumber(items.length) })}
          links={
            <>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0"
                tooltip={{ label: t("import.pick.review"), shortcut: shortcutLabel("peek") }}
                onClick={() => open(Math.min(cursor.current, items.length - 1))}
              >
                {t("import.pick.review")}
              </Button>
              <Button variant="link" size="sm" onClick={onClear} className="shrink-0">
                {t("import.pick.clear")}
              </Button>
            </>
          }
          actions={[
            {
              key: "match",
              label: t("import.pick.match", { count, formatted: formatNumber(count) }),
              onClick: match,
              variant: "primary",
            },
          ]}
        />
        <div ref={scrollerRef} className="max-h-[70vh] overflow-y-auto p-3">
          <MasonryGrid
            items={items}
            columnWidth={TILE_WIDTH}
            keyFor={(i) => i.key}
            renderItem={(item, aspectRatio) => {
              const index = indexOf.get(item.key) ?? 0;
              return (
                <PickTile
                  item={item}
                  index={index}
                  selected={selectedIds.has(item.key) || !!dragPreviewIds?.has(item.key)}
                  aspectRatio={aspectRatio}
                  onToggle={toggle}
                  onDragStart={dragProps.onDragSelectStart}
                  onDragEnter={dragProps.onDragSelectEnter}
                  onPreview={open}
                />
              );
            }}
          />
        </div>
      </section>
      {/* Outside the section: its key handler would otherwise see the viewer's keys too. */}
      {viewing !== null && slides.length > 0 && (
        <Lightbox
          slides={slides}
          index={Math.min(viewing, slides.length - 1)}
          onIndexChange={setViewing}
          onClose={close}
          footer={() => {
            const picked = selectedIds.has(items[viewing]?.key ?? "");
            return (
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                {/* design-token: light text on the viewer's dark surround, as its own counter. */}
                <span className="text-footnote text-white/70" role="status">
                  {t("import.pick.pickedCount", { count, formatted: formatNumber(count) })}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  tooltip={{ label: t("shortcuts.action.flagReject"), shortcut: shortcutLabel("flagReject") }}
                  onClick={() => flag(false, true)}
                >
                  {t("import.pick.skip")}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  aria-pressed={picked}
                  tooltip={{ label: t("shortcuts.action.flagPick"), shortcut: shortcutLabel("flagPick") }}
                  onClick={() => flag(true, true)}
                >
                  {t(picked ? "import.pick.picked" : "import.pick.pick")}
                </Button>
              </div>
            );
          }}
        />
      )}
    </>
  );
}
