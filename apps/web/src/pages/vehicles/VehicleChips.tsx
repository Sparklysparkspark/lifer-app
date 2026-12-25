import { useImperativeHandle, useState, type KeyboardEvent, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath } from "../../api/client";
import Button, { IconButton } from "../../components/Button";
import { Tooltip } from "../../components/Tooltip";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { matches, shortcutLabel } from "../../lib/keymap";
import { useApiRoute } from "../../lib/resource";
import {
  CONFIRM,
  REJECT,
  acceptable,
  confirmVehicle,
  detailChips,
  facetLabel,
  isSure,
  sortFacets,
  splitFacet,
  type Link,
  type VehiclePhoto,
} from "./axes";
import IdentifyVehicleDialog from "./IdentifyVehicleDialog";

// Past this many the row folds, so a photo with hundreds of details keeps the photo in view.
const FOLDED = 12;

const CHIP = "inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-footnote text-left";
// design-token: light on the viewer's dark backdrop, as TagEditor's chips there.
const SOLID = `${CHIP} border-white/30 bg-white/10 text-white`;
// design-token: as SOLID, dashed while only suggested.
const DASHED = `${CHIP} border-dashed border-white/40 text-white/90`;
// design-token: the chip's secondary text on the dark backdrop.
const DIM = "text-white/60";
// design-token: a link on the dark backdrop, as the viewer caption's links.
const MORE_LINK = "text-white/70! hover:text-white!";
// design-token: the chip's remove and confirm buttons on the dark backdrop.
const CHIP_BUTTON = "h-4! min-w-4! shrink-0 text-white/70! hover:text-white!";

/** What the viewer's keys reach: Enter accepts the sure suggestions, S opens Identify. */
export interface VehicleChipKeys {
  acceptAll: () => void;
  identify: () => void;
}

const APP_SOURCE: Link["source"] = "app";

function SourceIcon({ source }: { source: Link["source"] }) {
  const path = {
    folder: "M2 4.5h4l1.5 1.5H14v6.5H2z",
    keyword: "M2 2h6l6 6-6 6-6-6zM5 5h.01",
    picture: "M2 4h12v9H2zM5 10l2.5-3 2 2 1.5-1.5L13 10",
    user: "M8 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 14c0-2.8 2.2-4.5 5-4.5s5 1.7 5 4.5",
    app: "M3 3h10v10H3zM6 6h4v4H6z",
  }[source];
  return (
    <svg viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" aria-hidden="true">
      <path d={path} strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

/** A connected app's suggested detail: dashed, with the app's own name (or "another app") on its
 *  icon, and accept or turn down. */
function OfferedChip({
  offer,
  busy,
  onDecide,
}: {
  offer: VehiclePhoto["suggestedTags"][number] & { facet: string; value: string };
  busy: boolean;
  onDecide: (accept: boolean) => void;
}) {
  const { t } = useTranslation();
  const name = `${facetLabel(offer.facet)} ${offer.value}`;
  const apps = offer.sources.map((s) => s.name).filter(Boolean);
  const from = apps.length
    ? t("vehicles.source.appNamed", { app: apps.join(", "), name })
    : t("vehicles.source.app", { name });
  return (
    <span className={DASHED}>
      <Tooltip content={{ label: from }}>
        {(tip) => (
          <span {...tip} role="img" aria-label={from} className={DIM}>
            <SourceIcon source={APP_SOURCE} />
          </span>
        )}
      </Tooltip>
      <span className={`shrink-0 ${DIM}`}>{facetLabel(offer.facet)}</span>
      <span className="min-w-0 wrap-anywhere">{offer.value}</span>
      <IconButton
        tone="plain"
        className={CHIP_BUTTON}
        aria-label={t("vehicles.chips.confirm", { name })}
        disabled={busy}
        onClick={() => onDecide(true)}
      >
        ✓
      </IconButton>
      <IconButton
        tone="plain"
        className={CHIP_BUTTON}
        aria-label={t("vehicles.chips.reject", { name })}
        disabled={busy}
        onClick={() => onDecide(false)}
      >
        ×
      </IconButton>
    </span>
  );
}

/** Under a vehicle photo in the viewer: what it shows and its details, each a chip. A suggestion
 *  is dashed with where it came from, and is confirmed or removed on its own. */
export default function VehicleChips({
  captureId,
  onChanged,
  keys,
}: {
  captureId: string;
  /** After a change, so the page's own copy of the photo (its tags) follows. */
  onChanged?: () => void;
  keys?: Ref<VehicleChipKeys | null>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [identifying, setIdentifying] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const [busy, setBusy] = useState(false);
  const res = useApiRoute(apiPath("/vehicles/photos", {}, new URLSearchParams({ captureId })));
  const photo = res.data?.items[0] ?? null;
  const subjects = photo?.subjects ?? [];
  const kind = subjects[0]?.kind ?? null;
  const facets = detailChips(photo?.tags ?? [], kind, subjects.length > 0);
  // A connected app's suggestions, dashed among the details in the kind's order.
  const offered = (photo?.suggestedTags ?? []).flatMap((s) => {
    const f = splitFacet(s.tag);
    return f ? [{ ...s, ...f, offered: true as const }] : [];
  });
  const details = sortFacets<(typeof facets)[number] | (typeof offered)[number]>([...facets, ...offered], kind);

  const reading = (link: Link) =>
    ({
      folder: t("vehicles.source.folder", { name: link.name }),
      keyword: t("vehicles.source.keyword", { name: link.name }),
      picture: t("vehicles.source.picture", { name: link.name }),
      user: t("vehicles.source.user", { name: link.name }),
      app: t("vehicles.source.app", { name: link.name }),
    })[link.source];

  const refresh = () => {
    void res.reload();
    onChanged?.();
  };

  // Confirming one takes back any other confirmed vehicle; Undo puts every one back as it was.
  async function change(link: Link, action: "confirm" | "reject") {
    if (busy) return;
    setBusy(true);
    try {
      const subject = { captureIds: [captureId], subjectId: link.subjectId };
      const undo =
        action === CONFIRM
          ? await confirmVehicle(subject.captureIds, subject.subjectId)
          : await api.post("/vehicles/photos/subject", { ...subject, action }).then(
              () => () =>
                api.post("/vehicles/photos/subject", {
                  ...subject,
                  action: link.state === "confirmed" ? "restore" : "reset",
                }),
            );
      refresh();
      toast.show(t(action === CONFIRM ? "vehicles.chips.confirmed" : "vehicles.chips.rejected", { name: link.name }), {
        tone: "success",
        actions: [
          {
            label: t("common.undo"),
            onClick: () =>
              void undo()
                .then(refresh)
                .catch((err) => toast.error(errorMessage(err, t("vehicles.chips.failed")))),
          },
        ],
      });
    } catch (err) {
      toast.error(errorMessage(err, t("vehicles.chips.failed")));
    } finally {
      setBusy(false);
    }
  }

  // Accepting a connected app's suggestion makes the tag the user's own; turning it down keeps a
  // re-send from bringing it back. Undo makes it that app's suggestion again either way.
  async function decide(s: VehiclePhoto["suggestedTags"][number], accept: boolean) {
    if (busy) return;
    setBusy(true);
    const f = splitFacet(s.tag)!;
    const name = `${facetLabel(f.facet)} ${f.value}`;
    const sources = s.sources.map((x) => x.source);
    try {
      if (accept) await api.patch("/captures/tags", { captureIds: [captureId], tags: [s.tag] });
      else await api.post("/vehicles/photos/suggestion", { captureId, tag: s.tag, action: "reject" });
      refresh();
      toast.show(t(accept ? "vehicles.chips.confirmed" : "vehicles.chips.rejected", { name }), {
        tone: "success",
        actions: [
          {
            label: t("common.undo"),
            onClick: () =>
              void api
                .post("/vehicles/photos/suggestion", { captureId, tag: s.tag, action: "restore", sources })
                .then(refresh)
                .catch((err) => toast.error(errorMessage(err, t("vehicles.chips.failed")))),
          },
        ],
      });
    } catch (err) {
      toast.error(errorMessage(err, t("vehicles.chips.failed")));
    } finally {
      setBusy(false);
    }
  }

  async function setTags(tags: string[], undoTo?: string[]) {
    try {
      await api.patch(apiPath("/captures/{id}/tags", { id: captureId }), { tags });
      refresh();
      if (undoTo)
        toast.show(t("vehicles.chips.removed"), {
          tone: "success",
          actions: [{ label: t("common.undo"), onClick: () => void setTags(undoTo) }],
        });
    } catch (err) {
      toast.error(errorMessage(err, t("vehicles.chips.failed")));
    }
  }

  useImperativeHandle(keys, () => ({
    acceptAll: () => {
      const [sure] = acceptable(subjects);
      if (sure) void change(sure, CONFIRM);
      else if (subjects.some((s) => s.state === "suggested")) toast.info(t("vehicles.chips.noneSure"));
    },
    identify: () => setIdentifying(true),
  }));

  // Left and Right step between the chips' buttons, as in a toolbar, instead of paging photos.
  function stepFocus(e: KeyboardEvent<HTMLDivElement>) {
    const back = matches(e.nativeEvent, "stepDown");
    if (!back && !matches(e.nativeEvent, "stepUp")) return;
    const buttons = [...e.currentTarget.querySelectorAll("button")];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, at + (back ? -1 : 1)))]?.focus();
  }

  if (!photo) return null;
  const chips: Array<{ key: string; link?: Link; facet?: (typeof details)[number] }> = [
    ...subjects.map((link) => ({ key: link.subjectId, link })),
    ...details.map((f) => ({ key: `${"offered" in f ? "offered:" : ""}${f.tag}`, facet: f })),
  ];
  const shown = unfolded ? chips : chips.slice(0, FOLDED);
  const identifyLabel = subjects.length === 0 ? t("vehicles.chips.identify") : t("vehicles.chips.edit");

  return (
    <div
      role="toolbar"
      aria-label={t("vehicles.chips.label")}
      // Unfolded, hundreds of chips scroll inside the row so the photo stays in view.
      className={`flex flex-wrap items-center justify-center gap-1.5 pt-2 ${unfolded ? "max-h-48 overflow-y-auto" : ""}`}
      onKeyDown={stepFocus}
    >
      {shown.map(({ key, link, facet }) =>
        link ? (
          <span key={key} className={link.state === "confirmed" ? SOLID : DASHED}>
            {link.state === "suggested" && (
              <Tooltip content={{ label: reading(link) }}>
                {(tip) => (
                  <span {...tip} role="img" aria-label={reading(link)} className={DIM}>
                    <SourceIcon source={link.source} />
                  </span>
                )}
              </Tooltip>
            )}
            <span className="min-w-0 wrap-anywhere">
              {link.state === "suggested" && !isSure(link) ? t("vehicles.chips.maybe", { name: link.name }) : link.name}
            </span>
            {link.state === "suggested" && (
              <IconButton
                tone="plain"
                className={CHIP_BUTTON}
                aria-label={t("vehicles.chips.confirm", { name: link.name })}
                tooltip={isSure(link) ? { shortcut: shortcutLabel("reviewConfirm") } : undefined}
                disabled={busy}
                onClick={() => void change(link, CONFIRM)}
              >
                ✓
              </IconButton>
            )}
            <IconButton
              tone="plain"
              className={CHIP_BUTTON}
              aria-label={t("vehicles.chips.reject", { name: link.name })}
              disabled={busy}
              onClick={() => void change(link, REJECT)}
            >
              ×
            </IconButton>
          </span>
        ) : "offered" in facet! ? (
          <OfferedChip key={key} offer={facet} busy={busy} onDecide={(accept) => void decide(facet, accept)} />
        ) : (
          <span key={key} className={SOLID}>
            <span className={`shrink-0 ${DIM}`}>{facetLabel(facet!.facet)}</span>
            <span className="min-w-0 wrap-anywhere">{facet!.value}</span>
            <IconButton
              tone="plain"
              className={CHIP_BUTTON}
              aria-label={t("vehicles.chips.removeFacet", { facet: facetLabel(facet!.facet), value: facet!.value })}
              onClick={() =>
                void setTags(
                  photo.tags.filter((tag) => tag !== facet!.tag),
                  photo.tags,
                )
              }
            >
              ×
            </IconButton>
          </span>
        ),
      )}
      {chips.length > FOLDED && (
        <Button variant="link" size="sm" className={MORE_LINK} onClick={() => setUnfolded((u) => !u)}>
          {unfolded
            ? t("vehicles.chips.fewer")
            : t("vehicles.chips.more", { count: chips.length - FOLDED, shown: formatNumber(chips.length - FOLDED) })}
        </Button>
      )}
      <Button
        variant="secondary"
        size="sm"
        tooltip={{ label: identifyLabel, shortcut: shortcutLabel("changeSpecies") }}
        onClick={() => setIdentifying(true)}
      >
        {identifyLabel}
      </Button>
      {identifying && (
        <IdentifyVehicleDialog
          captureIds={[captureId]}
          photo={{ captureId, event: photo.event, kind }}
          onClose={() => setIdentifying(false)}
          onChanged={refresh}
        />
      )}
    </div>
  );
}
