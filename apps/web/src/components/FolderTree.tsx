// The checklist tree Lightroom's folder choice and Review's folder view share: built for thousands
// of folders, with counts, a name filter and subfolders that follow a checked parent.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button, { IconButton } from "./Button";
import Checkbox from "./Checkbox";
import Chevron from "./Chevron";
import SearchInput from "./SearchInput";
import { formatNumber } from "../lib/format";
import { matches } from "../lib/keymap";

// Rows shown before "Show more": a catalogue can hold thousands of folders.
const PAGE = 200;
// Deeper levels stop indenting, so long names keep their room.
const MAX_INDENT = 8;

export interface TreeNode {
  key: string;
  parent: string | null;
  name: string;
  count: number;
  /** Small text after the name (a mode marker, "Not connected"). */
  hint?: string;
  /** Shown muted: its drive isn't connected now. It still filters. */
  unavailable?: boolean;
}

interface Row {
  node: TreeNode;
  depth: number;
  /** Where it sits, for a filtered list that drops the tree. */
  trail: string;
}

/** Parents, children and ancestry for one tree, built once per tree. */
function indexOf(nodes: TreeNode[]) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const children = new Map<string | null, TreeNode[]>();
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

/** Checklist tree of folders (or Lightroom collections), filtered by name, opened a level at a time. */
export default function FolderTree({
  nodes,
  checked,
  inherits,
  onToggle,
  label,
}: {
  nodes: TreeNode[];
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
    const trail = (n: TreeNode) =>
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
        // The tree sits in a dialog's form: Enter here filters, it doesn't submit.
        onKeyDown={(e) => {
          if (matches(e, "confirm")) e.preventDefault();
        }}
        placeholder={t("folderTree.filter")}
        aria-label={t("folderTree.filter")}
        size="md"
      />
      <ul aria-label={label} className="max-h-96 overflow-y-auto rounded-control border border-line py-1">
        {rows.length === 0 && <li className="px-3 py-2 text-callout text-muted">{t("folderTree.noMatch")}</li>}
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
                <IconButton
                  tone="plain"
                  onClick={() => toggleOpen(node.key)}
                  aria-expanded={open.has(node.key)}
                  aria-label={t("folderTree.expand", { name: node.name })}
                  className="w-6 shrink-0"
                >
                  <Chevron open={open.has(node.key)} />
                </IconButton>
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
                <span
                  title={node.name}
                  className={`min-w-0 flex-1 break-words ${node.unavailable ? "text-muted" : ""}`}
                >
                  {node.name}
                  {/* Kept whole: under a long name it wraps as one piece, never mid-word. */}
                  {node.hint && (
                    <span className="ml-2 inline-block whitespace-nowrap text-footnote text-muted">{node.hint}</span>
                  )}
                </span>
                <span className="shrink-0 tabular-nums text-footnote text-muted">{formatNumber(node.count)}</span>
              </Checkbox>
            </li>
          );
        })}
        {rows.length > shown && (
          <li className="px-3 py-1">
            <Button variant="link" size="sm" onClick={() => setShown((n) => n + PAGE)}>
              {t("folderTree.more", { count: Math.min(PAGE, rows.length - shown) })}
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}
