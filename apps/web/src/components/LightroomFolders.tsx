// Lightroom Classic's folder choice for the catalogue last opened, from outside its import page:
// what its imports and re-reads cover, saved with Undo. Desktop only; nothing shows until a
// catalogue has been opened.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import Button from "./Button";
import Modal from "./Modal";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { useLightroomScopeSave } from "../hooks/useLightroomScopeSave";
import { errorMessage } from "../lib/errorMessage";
import { ignore } from "../lib/ignore";
import LightroomScope, { type CatalogTree, type Scope } from "../pages/import/LightroomScope";
import { SettingRow } from "../pages/settings/shared";

const FORM = "lightroom-folders";
const WHOLE: Scope = { folders: [], subfolders: true, collections: [] };

type Props = { row?: boolean; onChanged?: () => void };

/** The Lightroom catalogue path, or null off the desktop app or with none found. */
export function useLightroomCatalog(): string | null {
  const desktop = useDeploymentMode() === "desktop";
  const [catalog, setCatalog] = useState<string | null>(null);
  useEffect(() => {
    if (desktop)
      api.get("/lightroom/catalog").then((r) => setCatalog(r.path), ignore("Couldn't look up the catalogue"));
  }, [desktop]);
  return catalog;
}

export default function LightroomFolders(props: Props) {
  const catalog = useLightroomCatalog();
  return catalog ? <Chooser {...props} catalog={catalog} /> : null;
}

function Chooser({ row = false, onChanged, catalog }: Props & { catalog: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tree, setTree] = useState<CatalogTree | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const name = catalog.split(/[\\/]/).pop() ?? catalog;

  function show() {
    setOpen(true);
    setTree(null);
    setFailed(null);
    api.post("/lightroom/tree", { path: catalog }).then(setTree, (err: unknown) => setFailed(err ?? new Error()));
  }

  // The dialog closes at once.
  const save = useLightroomScopeSave(() => onChanged?.());

  const button = (
    <Button variant={row ? "secondary" : "link"} size={row ? undefined : "sm"} onClick={show}>
      {row ? t("lightroom.folders.choose") : t("lightroom.folders.title")}
    </Button>
  );
  return (
    <>
      {row ? <SettingRow label={t("lightroom.folders.title")} description={name} control={button} /> : button}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="lg"
        title={t("lightroom.folders.title")}
        description={t("lightroom.folders.description", { name })}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" form={FORM} disabled={!tree}>
              {t("lightroom.folders.save")}
            </Button>
          </>
        }
      >
        {failed != null ? (
          <p className="text-callout text-muted">{errorMessage(failed, t("lightroom.treeFailed"))}</p>
        ) : (
          tree && (
            <LightroomScope
              tree={tree}
              scope={tree.scope ?? WHOLE}
              formId={FORM}
              onCancel={() => setOpen(false)}
              onDone={(next) => {
                setOpen(false);
                void save(catalog, tree.scope ?? WHOLE, next);
              }}
            />
          )
        )}
      </Modal>
    </>
  );
}
