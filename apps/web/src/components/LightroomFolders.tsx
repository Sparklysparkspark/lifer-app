// Lightroom Classic's folder choice for the catalogue last opened, from outside its import page:
// what its imports and re-reads cover. Folders left out take their waiting photos out of Review,
// with Undo. Desktop only; nothing shows until a catalogue has been opened.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import Button from "./Button";
import Modal from "./Modal";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { useToast } from "../hooks/useToast";
import { errorMessage } from "../lib/errorMessage";
import { ignore } from "../lib/ignore";
import LightroomScope, { type CatalogTree, type Scope } from "../pages/import/LightroomScope";
import { SettingRow } from "../pages/settings/shared";

const FORM = "lightroom-folders";
const WHOLE: Scope = { folders: [], subfolders: true, collections: [] };

type Props = { row?: boolean; onChanged?: () => void };

export default function LightroomFolders(props: Props) {
  const desktop = useDeploymentMode() === "desktop";
  const [catalog, setCatalog] = useState<string | null>(null);
  useEffect(() => {
    if (desktop)
      api.get("/lightroom/catalog").then((r) => setCatalog(r.path), ignore("Couldn't look up the catalogue"));
  }, [desktop]);
  return catalog ? <Chooser {...props} catalog={catalog} /> : null;
}

function Chooser({ row = false, onChanged, catalog }: Props & { catalog: string }) {
  const { t } = useTranslation();
  const toast = useToast();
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

  // The dialog closes at once; the catalogue is read again in the background.
  async function save(path: string, before: Scope, scope: Scope) {
    try {
      const { folders, restored, photos, restoredPhotos } = await api.post("/lightroom/scope", { path, scope });
      onChanged?.();
      // Puts back exactly what this save changed: the scope, and the folders it ignored or brought back.
      const undo = async () => {
        try {
          await api.post("/lightroom/scope", { path, scope: before, review: false });
          if (folders.length > 0) await api.post("/library/set-aside/folders/unignore", { paths: folders });
          if (restored.length > 0)
            await api.post("/library/set-aside/folders/ignore", { paths: restored, lightroom: true });
          onChanged?.();
        } catch (err) {
          toast.error(errorMessage(err, t("lightroom.folders.failed")));
        }
      };
      const message =
        photos > 0 && restoredPhotos > 0
          ? t("lightroom.folders.both", { out: photos, back: restoredPhotos })
          : photos > 0
            ? t("lightroom.folders.leftOut", { count: photos })
            : restoredPhotos > 0
              ? t("lightroom.folders.restored", { count: restoredPhotos })
              : t("lightroom.folders.saved");
      toast.show(message, {
        tone: "success",
        actions: [{ label: t("common.undo"), onClick: () => void undo() }],
      });
    } catch (err) {
      toast.error(errorMessage(err, t("lightroom.folders.failed")));
    }
  }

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
