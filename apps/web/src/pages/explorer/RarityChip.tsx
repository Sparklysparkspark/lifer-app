// How rare a species or group is, in the Tree of life's rarity view: a swatch on the circle's rarity
// band scale and its tier, or for a group the average tier and how many are rare or rarer.
import { useTranslation } from "react-i18next";
import { tierLabel } from "../../lib/speciesGroups";
import TierLabel from "../../components/TierLabel";
import { RARITY_BG, RARITY_STEPS, rarityOf, rarityText, type TreeNode } from "./treeModel";

/** `text` replaces the tier wording, as the detail pane's "Legendary in Canada". */
export default function RarityChip({ node, text }: { node: TreeNode; text?: string }) {
  const { t } = useTranslation();
  const rarity = rarityOf(node);
  if (!rarity) return null;
  // A species' tier is a pill like everywhere else; a group's summary is a plain line, not a tag.
  if (node.rank !== "species" && !text) return <span>{rarityText(t, node)}</span>;
  return <TierLabel>{text ?? rarityText(t, node)}</TierLabel>;
}

/** The band's scale under the circle, commonest to rarest: one strip of the tier colours, each
 *  named on hover, then "Common to Legendary", as on the website. */
export function RarityLegend() {
  const { t } = useTranslation();
  const first = tierLabel(RARITY_STEPS[0]!);
  const last = tierLabel(RARITY_STEPS[RARITY_STEPS.length - 1]!);
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-footnote text-muted">
      <span>{t("explorer.rarity.edge")}</span>
      <span
        role="img"
        aria-label={`${t("explorer.rarity.legend")}: ${RARITY_STEPS.map((tier) => tierLabel(tier)).join(", ")}`}
        className="inline-flex"
      >
        {RARITY_STEPS.map((tier, i) => (
          <span key={tier} title={tierLabel(tier)} className={`h-2.5 w-3.5 ${RARITY_BG[i]}`} />
        ))}
      </span>
      <span>{t("explorer.rarity.range", { from: first, to: last })}</span>
    </div>
  );
}
