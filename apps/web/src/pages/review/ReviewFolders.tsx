// The folders Review's photos wait in, as a tree, to ignore one or many at once. An ignored folder's
// photos leave Review, and later scans skip it and its subfolders. Undo brings them back.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import Button from "../../components/Button";
import FolderTree from "../../components/FolderTree";
import Modal from "../../components/Modal";
import { errorMessage } from "../../lib/errorMessage";
import { folderNodes, type Folder } from "./setAside";

export default function ReviewFolders({ onIgnore }: { onIgnore: (paths: string[]) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const nodes = useMemo(() => folderNodes(folders ?? []), [folders]);

  function show() {
    setOpen(true);
    setChecked(new Set());
    setFailed(null);
    api.get("/library/set-aside/folders").then(
      (r) => setFolders(r.folders),
      (err: unknown) => setFailed(err ?? new Error()),
    );
  }
  // A checked parent covers its subfolders, so only the topmost go to the server.
  const chosen = [...checked].filter((p) => ![...checked].some((q) => isUnder(p, q)));

  return (
    <>
      <Button variant="link" size="sm" onClick={show}>
        {t("review.folders.open")}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="lg"
        title={t("review.folders.title")}
        description={t("review.folders.description")}
        onSubmit={() => {
          setOpen(false);
          onIgnore(chosen);
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={chosen.length === 0}>
              {chosen.length === 0
                ? t("review.folders.ignoreNone")
                : t("review.folders.ignore", { count: chosen.length })}
            </Button>
          </>
        }
      >
        {failed != null ? (
          <p className="text-callout text-muted">{errorMessage(failed, t("review.folders.loadFailed"))}</p>
        ) : (
          folders && (
            <FolderTree
              nodes={nodes}
              checked={checked}
              inherits
              label={t("review.folders.title")}
              onToggle={(key, on) =>
                setChecked((prev) => {
                  const next = new Set(prev);
                  if (on) next.add(key);
                  else next.delete(key);
                  return next;
                })
              }
            />
          )
        )}
      </Modal>
    </>
  );
}

const isUnder = (p: string, dir: string) => p.startsWith(`${dir}/`) || p.startsWith(`${dir}\\`);
