import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Mode } from "@lifer/shared";
import type { ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FolderTree from "../../components/FolderTree";
import FormMessage from "../../components/FormMessage";
import { Spinner } from "../../components/LoadingScreen";
import SidePanel from "../../components/SidePanel";
import { errorMessage } from "../../lib/errorMessage";
import { useApiResource } from "../../lib/resource";
import { folderNodes, MODE_NAMES } from "./libraryFolderNodes";

// The Library's folder filter: the real folders on disk, with photo counts for the modes shown.
// A drive that isn't connected still lists its folders; its photos filter like any other's.
export default function LibraryFolders({
  open,
  onClose,
  modes,
  checked,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  /** The modes the Library is showing: one in a single-mode view, all of them in the All view. */
  modes: readonly Mode[];
  checked: readonly string[];
  onChange: (folders: readonly string[]) => void;
}) {
  const { t } = useTranslation();
  const resource = useApiResource<ApiResponse<"/gallery/folders">>(open ? "/gallery/folders" : null);
  const nodes = useMemo(
    () => folderNodes(resource.data?.folders ?? [], modes, (m) => t(MODE_NAMES[m]), t("library.folders.notConnected")),
    [resource.data, modes, t],
  );
  const set = useMemo(() => new Set(checked), [checked]);
  return (
    <SidePanel
      open={open}
      onClose={onClose}
      title={t("library.folders.title")}
      description={t("library.folders.description")}
      footerStart={
        checked.length > 0 ? (
          <Button variant="link" size="sm" onClick={() => onChange([])}>
            {t("library.folders.clear")}
          </Button>
        ) : undefined
      }
    >
      {resource.error && !resource.data ? (
        <div className="flex items-center gap-3">
          <FormMessage error={errorMessage(resource.error, t("library.folders.loadFailed"))} className="flex-1" />
          <Button variant="secondary" size="sm" onClick={() => void resource.reload()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : !resource.data ? (
        <Spinner />
      ) : nodes.length === 0 ? (
        <p className="text-callout text-muted">{t("library.folders.none")}</p>
      ) : (
        <FolderTree
          nodes={nodes}
          checked={set}
          inherits
          label={t("library.folders.title")}
          onToggle={(key, on) => onChange(on ? [...checked, key] : checked.filter((k) => k !== key))}
        />
      )}
    </SidePanel>
  );
}
