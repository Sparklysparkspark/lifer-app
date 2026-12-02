import { useTranslation } from "react-i18next";
import type { FolderDropHint as Hint } from "../hooks/useFolderDrop";

/** Said after a folder was dropped where its path can't be known: use `button` instead. */
export default function FolderDropHint({ hint, button }: { hint: Hint; button: string }) {
  const { t } = useTranslation();
  if (!hint) return null;
  return (
    <p role="status" className="text-footnote text-muted">
      {t(hint === "browser" ? "folderDrop.browser" : "folderDrop.desktop", { button: button.replace(/…$/, "") })}
    </p>
  );
}
