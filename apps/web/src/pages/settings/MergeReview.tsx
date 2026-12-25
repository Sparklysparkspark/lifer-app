import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import { useLightbox } from "../../components/Lightbox";
import { ManageList, RowThumb, type ManageRow } from "../../components/ManageListPage";
import Modal from "../../components/Modal";
import SegmentedControl from "../../components/SegmentedControl";
import { formatDate } from "../../lib/format";
import { ignore } from "../../lib/ignore";
import { photoSlide } from "../../lib/photoSlide";

type Summary = NonNullable<ApiResponse<"/library/merge">["summary"]>;
type Decision = ApiResponse<"/library/merge/decisions">["items"][number];
type Tab = "added" | "matched" | "leftOut";

const PAGE = 500;
// What each tab asks the merge's record for.
const QUERY: Record<Tab, { action: string; table?: string }> = {
  added: { action: "added", table: "captures_all" },
  matched: { action: "matched", table: "captures_all" },
  leftOut: { action: "dropped,secret-dropped" },
};
const KIND_KEYS: Record<string, string> = {
  captures_all: "settings.library.bringOver.review.kind.photo",
  albums: "settings.library.bringOver.review.kind.album",
  trips: "settings.library.bringOver.review.kind.trip",
  immich_links: "settings.library.bringOver.review.kind.immich",
  user_inaturalist_accounts: "settings.library.bringOver.review.kind.inaturalist",
};
const OTHER_KIND = "settings.library.bringOver.review.kind.other";
// The merge records why it left a row out in its own words; these are the ones it writes.
const REASONS: Record<string, string> = {
  "refers to a row that did not come over": "settings.library.bringOver.review.reason.orphan",
  "queued on a copy already here": "settings.library.bringOver.review.reason.queued",
  "this library has its own": "settings.library.bringOver.review.reason.own",
};
const SECRET_REASON = "settings.library.bringOver.review.reason.secret";

const fileName = (ref: string | null | undefined) => ref?.split(/[\\/]/).pop() || null;

/** Every photo the merge brought in or found already here, and what it left out, a page at a time. */
export default function MergeReview({
  open,
  onClose,
  summary,
}: {
  open: boolean;
  onClose: () => void;
  summary: Summary;
}) {
  const { t } = useTranslation();
  const viewer = useLightbox();
  const leftOut = summary.dropped + summary.secretsDropped;
  // Only tabs with something in them; Merged in when there's nothing at all.
  const tabs = (
    [
      { value: "added", label: t("settings.library.bringOver.review.added"), count: summary.added },
      { value: "matched", label: t("settings.library.bringOver.review.matched"), count: summary.alreadyThere },
      { value: "leftOut", label: t("settings.library.bringOver.review.leftOut"), count: leftOut },
    ] as const
  ).filter((o, i) => o.count > 0 || (i === 0 && summary.alreadyThere + leftOut === 0));
  const [tab, setTab] = useState<Tab>(tabs[0].value);
  const [items, setItems] = useState<Decision[]>([]);
  const [done, setDone] = useState(false);
  const loading = useRef(false);
  // Bumped per tab, so a page asked for by the last tab is dropped.
  const gen = useRef(0);

  const load = useCallback(
    (after: number, reset: boolean) => {
      if (loading.current && !reset) return;
      loading.current = true;
      const mine = gen.current;
      api
        .get(apiPath("/library/merge/decisions", {}, { ...QUERY[tab], after, limit: PAGE }))
        .then((res) => {
          if (mine !== gen.current) return;
          setItems((prev) => (reset ? res.items : [...prev, ...res.items]));
          setDone(res.items.length < PAGE);
        })
        .catch(ignore("Couldn't load the merge's review list"))
        .finally(() => (loading.current = false));
    },
    [tab],
  );
  // Mounted only while open, so the first page loads here; a tab change starts the list afresh.
  useEffect(() => load(0, true), [load]);
  const choose = (next: Tab) => {
    if (next === tab) return;
    gen.current++;
    setItems([]);
    setDone(false);
    setTab(next);
  };

  const photos = items.filter((d) => d.photo?.id);
  const show = (d: Decision) =>
    viewer.open(
      photos.map((p) => photoSlide({ photoId: p.photo!.id! })),
      photos.indexOf(d),
    );

  const rows: ManageRow[] = items.map((d) => {
    if (tab !== "leftOut") {
      const id = d.photo?.id;
      return {
        key: String(d.id),
        thumb: id ? (
          // raw-control: the photo, opening full size.
          <button
            type="button"
            aria-label={t("settings.library.bringOver.review.open")}
            onClick={() => show(d)}
            className="rounded-badge focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <RowThumb src={`/api/photos/${id}/thumb`} alt="" />
          </button>
        ) : (
          <RowThumb src={null} alt="" />
        ),
        primary: fileName(d.photo?.file) ?? t("settings.library.bringOver.review.kind.photo"),
        secondary: d.photo
          ? d.photo.takenAt && formatDate(d.photo.takenAt)
          : t("settings.library.bringOver.review.gone"),
      };
    }
    const reason =
      d.action === "secret-dropped"
        ? SECRET_REASON
        : REASONS[String((d.detail as { reason?: string } | null)?.reason ?? "")];
    return {
      key: String(d.id),
      primary: t(KIND_KEYS[d.table] ?? OTHER_KIND),
      secondary: reason ? t(reason) : undefined,
    };
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t("settings.library.bringOver.review.title")}
      footer={
        <Button size="sm" onClick={onClose}>
          {t("common.done")}
        </Button>
      }
    >
      {viewer.node}
      <div className="space-y-4">
        {tabs.length > 1 && (
          <SegmentedControl
            value={tab}
            options={tabs}
            onChange={choose}
            label={t("settings.library.bringOver.review.title")}
          />
        )}
        {done && rows.length === 0 ? (
          <p className="text-callout text-muted">{t("settings.library.bringOver.review.empty")}</p>
        ) : (
          rows.length > 0 && (
            <ManageList
              label={t("settings.library.bringOver.review.title")}
              rows={rows}
              more={done ? undefined : () => load(items[items.length - 1]?.id ?? 0, false)}
            />
          )
        )}
      </div>
    </Modal>
  );
}
