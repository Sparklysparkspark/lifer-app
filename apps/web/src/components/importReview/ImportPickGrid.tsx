import { memo, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import MasonryGrid from "../MasonryGrid";
import PhotoTile from "../PhotoTile";
import Button from "../Button";
import { SelectionBar } from "../SelectionActionRow";
import { useSelectMode } from "../../hooks/useSelectMode";
import { useLatest } from "../../hooks/useLatest";
import { matches } from "../../lib/keymap";
import { formatNumber } from "../../lib/format";
import { useFileThumb } from "../../lib/fileThumb";
import { photoFormatOf, isVideoFile } from "../../lib/photoFormats";
import { isRawFile } from "../../lib/rawExtensions";
import { apiPath } from "../../api/client";
import type { PickItem } from "../../lib/pickSession";

const TILE_WIDTH = 180;
const NOOP = () => {};

const PickTile = memo(function PickTile({
  item,
  index,
  selected,
  aspectRatio,
  onToggle,
  onDragStart,
  onDragEnter,
}: {
  item: PickItem;
  index: number;
  selected: boolean;
  aspectRatio: number;
  onToggle: (key: string, index: number, shift: boolean) => void;
  onDragStart: (index: number) => void;
  onDragEnter: (index: number) => void;
}) {
  const { t } = useTranslation();
  const { shown, raw } = item;
  const kind = { name: shown.name, type: shown.file?.type ?? "" };
  const video = isVideoFile(kind);
  // A folder's file is shown from its own preview by the local API; a picked file, here.
  const made = useFileThumb(shown.path ? null : shown.file);
  const src = shown.path ? (video ? null : apiPath("/uploads/source-folders/thumb", {}, { path: shown.path })) : made;
  const format = isRawFile(shown.name) ? "RAW" : video ? t("import.pick.video") : (photoFormatOf(kind) ?? "");
  return (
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
      label={
        <p className="mt-1 truncate text-caption text-muted" title={shown.name}>
          {raw ? t("import.pick.withRaw", { name: shown.name }) : shown.name}
        </p>
      }
    />
  );
});

/** Pick photos first: a folder's photos as a grid, nothing matched yet. Click, shift-click or drag
 *  to tick them; Match sends only those into the review below. */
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

  return (
    <section
      aria-label={t("import.pick.title")}
      className="overflow-hidden rounded-panel border border-line"
      // Mod+A and Mod+Shift+A, as in the Gallery; Enter matches what's ticked.
      onKeyDown={(e) => {
        if (matches(e, "selectAll")) {
          e.preventDefault();
          selectAll();
        } else if (matches(e, "selectNone")) {
          e.preventDefault();
          selectNone();
        } else if (matches(e, "confirm") && count > 0 && e.target === e.currentTarget) {
          e.preventDefault();
          match();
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
          <Button variant="link" size="sm" onClick={onClear} className="shrink-0">
            {t("import.pick.clear")}
          </Button>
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
      <div className="max-h-[70vh] overflow-y-auto p-3">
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
              />
            );
          }}
        />
      </div>
    </section>
  );
}
