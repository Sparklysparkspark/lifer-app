import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import FolderTree from "../../components/FolderTree";
import SegmentedControl from "../../components/SegmentedControl";

export type CatalogTree = ApiResponse<"/lightroom/tree", "post">;
export type Scope = { folders: string[]; subfolders: boolean; collections: number[] };

/** Choosing which of the catalogue's folders and collections a read covers; nothing chosen is all of it. */
export default function LightroomScope({
  tree,
  scope,
  onDone,
  onCancel,
  formId,
}: {
  tree: CatalogTree;
  scope: Scope;
  onDone: (scope: Scope) => void;
  onCancel: () => void;
  /** In a dialog: a form its footer's submit button sends, in place of the buttons here. */
  formId?: string;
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
  const done = () => onDone({ folders: [...folders], subfolders, collections: [...collections].map(Number) });

  const body = (
    <>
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
          <FolderTree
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
        <FolderTree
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
      {!formId && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={done}>{t("lightroom.scope.done")}</Button>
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
      )}
    </>
  );
  return formId ? (
    <form
      id={formId}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        done();
      }}
    >
      {body}
    </form>
  ) : (
    <div className="mt-3 space-y-3">{body}</div>
  );
}
