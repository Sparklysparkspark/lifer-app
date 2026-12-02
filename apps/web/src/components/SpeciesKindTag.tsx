import { useTranslation } from "react-i18next";
import TierLabel from "./TierLabel";

/** The quiet Hybrid or Custom pill, shaped like a tier pill; nothing for a species. */
export default function SpeciesKindTag({ kind, className }: { kind?: string | null; className?: string }) {
  const { t } = useTranslation();
  if (kind !== "hybrid" && kind !== "custom") return null;
  return (
    // Its own weight and style, not the bold or italic name it sits beside.
    <span className={`font-normal not-italic ${className ?? ""}`}>
      <TierLabel title={kind === "hybrid" ? t("species.kind.hybridTitle") : t("species.kind.customTitle")}>
        {kind === "hybrid" ? t("species.kind.hybrid") : t("species.kind.custom")}
      </TierLabel>
    </span>
  );
}
