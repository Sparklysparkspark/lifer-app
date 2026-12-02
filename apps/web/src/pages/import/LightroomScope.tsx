import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import Chevron from "../../components/Chevron";
import SearchInput from "../../components/SearchInput";
import SegmentedControl from "../../components/SegmentedControl";
import { formatNumber } from "../../lib/format";

export type CatalogTree = ApiResponse<"/lightroom/tree", "post">;
export type Scope = { folders: string[]; subfolders: boolean; collections: number[] };

// Rows shown before "Show more": a catalogue can hold thousands of folders.
const PAGE = 200;
// Deeper levels stop indenting, so long names keep their room.
const MAX_INDENT = 8;

interface Node {
  key: string;
  parent: string | null;
  name: string;
  count: number;
}

interface Row {
  node: Node;
  depth: number;
  /** Where it sits, for a filtered list that drops the tree. */
  trail: string;
}

/** Parents, children and ancestry for one tree, built once per tree. */
function indexOf(nodes: Node[]) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const children = new Map<string | null, Node[]>();
  for (const n of nodes) {
    // A parent the list doesn't hold makes it a root.
    const parent = n.parent !== null && byKey.has(n.parent) ? n.parent : null;
    children.set(parent, [...(children.get(parent) ?? []), n]);
  }
  const ancestors = (key: string): string[] => {
    const out: string[] = [];
    for (let at = byKey.get(key)?.parent ?? null; at !== null && out.length < 200; at = byKey.get(at)?.parent ?? null)
      out.push(at);
    return out;
  };
  return { byKey, children, ancestors };
}

/** Checklist tree of the catalogue's folders or collections, filtered by name, opened a level at a time. */
function ScopeTree({
  nodes,
  checked,
  inherits,
  onToggle,
  label,
}: {
  nodes: Node[];
  checked: ReadonlySet<string>;
  /** A checked node brings everything under it (sets always; folders with subfolders on). */
  inherits: boolean;
  onToggle: (key: string, on: boolean) => void;
  label: string;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const index = useMemo(() => indexOf(nodes), [nodes]);

  // Ancestors of a checked node show a dash; descendants of one show as checked when it brings them.
  const { partial, covered } = useMemo(() => {
    const partial = new Set<string>();
    const coveredBy = new Set<string>();
    for (const key of checked) for (const a of index.ancestors(key)) partial.add(a);
    if (inherits) for (const key of checked) coveredBy.add(key);
    const covered = (key: string) => inherits && index.ancestors(key).some((a) => coveredBy.has(a));
    return { partial, covered };
  }, [checked, inherits, index]);

  const rows = useMemo<Row[]>(() => {
    const trail = (n: Node) =>
      index
        .ancestors(n.key)
        .reverse()
        .map((k) => index.byKey.get(k)?.name ?? "")
        .join(" / ");
    const q = query.trim().toLowerCase();
    if (q)
      return nodes.filter((n) => n.name.toLowerCase().includes(q)).map((n) => ({ node: n, depth: 0, trail: trail(n) }));
    const out: Row[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const n of index.children.get(parent) ?? []) {
        out.push({ node: n, depth, trail: "" });
        if (open.has(n.key)) walk(n.key, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [nodes, index, open, query]);

  const toggleOpen = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="space-y-2">
      <SearchInput
        value={query}
        onChange={(q) => {
          setQuery(q);
          setShown(PAGE);
        }}
        placeholder={t("lightroom.scope.filter")}
        aria-label={t("lightroom.scope.filter")}
        size="md"
      />
      <ul aria-label={label} className="max-h-96 overflow-y-auto rounded-md border border-line py-1">
        {rows.length === 0 && <li className="px-3 py-2 text-callout text-muted">{t("lightroom.scope.noMatch")}</li>}
        {rows.slice(0, shown).map(({ node, depth, trail }) => {
          const hasChildren = !query.trim() && (index.children.get(node.key)?.length ?? 0) > 0;
          const isCovered = covered(node.key);
          return (
            <li
              key={node.key}
              className="flex items-center gap-1 py-1 pr-3"
              style={{ paddingLeft: `${8 + Math.min(depth, MAX_INDENT) * 20}px` }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() => toggleOpen(node.key)}
                  aria-expanded={open.has(node.key)}
                  aria-label={t("lightroom.scope.expand", { name: node.name })}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-surface-muted"
                >
                  <Chevron open={open.has(node.key)} />
                </button>
              ) : (
                <span className="w-6 shrink-0" aria-hidden="true" />
              )}
              <Checkbox
                checked={checked.has(node.key) || isCovered}
                indeterminate={!checked.has(node.key) && !isCovered && partial.has(node.key)}
                disabled={isCovered}
                onChange={(on) => onToggle(node.key, on)}
                className="min-w-0 flex-1"
                description={trail || undefined}
              >
                <span className="min-w-0 flex-1 break-words">{node.name}</span>
                <span className="shrink-0 tabular-nums text-footnote text-muted">{formatNumber(node.count)}</span>
              </Checkbox>
            </li>
          );
        })}
        {rows.length > shown && (
          <li className="px-3 py-1">
            <Button variant="link" size="sm" onClick={() => setShown((n) => n + PAGE)}>
              {t("lightroom.scope.more", { count: Math.min(PAGE, rows.length - shown) })}
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}

/** Choosing which of the catalogue's folders and collections a read covers; nothing chosen is all of it. */
export default function LightroomScope({
  tree,
  scope,
  onDone,
  onCancel,
}: {
  tree: CatalogTree;
  scope: Scope;
  onDone: (scope: Scope) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"folders" | "collections">(
    scope.collections.length > 0 && scope.folders.length === 0 ? "collections" : "folders",
  );
  const [folders, setFolders] = useState<ReadonlySet<string>>(new Set(scope.folders));
  const [collections, setCollections] = useState<ReadonlySet<string>>(new Set(scope.collections.map(String)));
  const [subfolders, setSubfolders] = useState(scope.subfolders);

  const folderNodes = useMemo(
    () => tree.folders.map((f) => ({ key: f.path, parent: f.parent, name: f.name, total: f.total, own: f.count })),
    [tree.folders],
  );
  const folderTree = useMemo(
    () => folderNodes.map((f) => ({ key: f.key, parent: f.parent, name: f.name, count: subfolders ? f.total : f.own })),
    [folderNodes, subfolders],
  );
  const collectionTree = useMemo(
    () =>
      tree.collections.map((c) => ({
        key: String(c.id),
        parent: c.parent === null ? null : String(c.parent),
        name: c.name,
        count: c.count,
      })),
    [tree.collections],
  );
  const toggle = (set: (f: (prev: ReadonlySet<string>) => ReadonlySet<string>) => void) => (key: string, on: boolean) =>
    set((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const none = folders.size === 0 && collections.size === 0;

  return (
    <div className="mt-3 space-y-3">
      <SegmentedControl
        label={t("lightroom.scope.title")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "folders", label: t("lightroom.scope.foldersTab"), count: folders.size || undefined },
          { value: "collections", label: t("lightroom.scope.collectionsTab"), count: collections.size || undefined },
        ]}
      />
      {tab === "folders" ? (
        <>
          <Checkbox checked={subfolders} onChange={setSubfolders}>
            {t("lightroom.scope.subfolders")}
          </Checkbox>
          <ScopeTree
            key="folders"
            nodes={folderTree}
            checked={folders}
            inherits={subfolders}
            onToggle={toggle(setFolders)}
            label={t("lightroom.scope.foldersTab")}
          />
        </>
      ) : collectionTree.length === 0 ? (
        <p className="text-callout text-muted">{t("lightroom.scope.noCollections")}</p>
      ) : (
        <ScopeTree
          key="collections"
          nodes={collectionTree}
          checked={collections}
          inherits
          onToggle={toggle(setCollections)}
          label={t("lightroom.scope.collectionsTab")}
        />
      )}
      {tab === "collections" && tree.smartCollections > 0 && (
        <p className="text-footnote text-muted">{t("lightroom.scope.smart")}</p>
      )}
      <p className="text-footnote text-muted">{t("lightroom.scope.hint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => onDone({ folders: [...folders], subfolders, collections: [...collections].map(Number) })}
        >
          {t("lightroom.scope.done")}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="ghost"
          disabled={none}
          onClick={() => {
            setFolders(new Set());
            setCollections(new Set());
          }}
        >
          {t("lightroom.scope.clear")}
        </Button>
      </div>
    </div>
  );
}
