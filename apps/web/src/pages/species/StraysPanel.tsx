import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus } from "@lifer/shared";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import Panel from "../../components/Panel";
import ProgressiveImg from "../../components/ProgressiveImg";
import { useLightbox } from "../../components/Lightbox";
import type { SpeciesResult } from "../../components/SpeciesPicker";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useReassignCapture } from "../../hooks/usePhotoEdits";
import { useToast } from "../../hooks/useToast";
import { mapWithConcurrency } from "../../lib/concurrency";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { photoSlide } from "../../lib/photoSlide";
import { useSpeciesName } from "../../lib/speciesName";
import { useNavigate } from "react-router-dom";

type StrayStatus = ApiResponse<"/species/{id}/strays", "get">;
type Stray = NonNullable<StrayStatus["result"]>["strays"][number];
const PAGE = 50;

/** Starts the check from the page's More menu (`startRequest` bumps) and shows its results here,
 *  on the species it ran for: nothing is queued anywhere else. */
export default function StraysPanel({
  species,
  startRequest,
  startNow = false,
  reload,
}: {
  species: SpeciesResult;
  startRequest: number;
  /** Start a run as the panel opens (the page was opened to check). */
  startNow?: boolean;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const speciesName = useSpeciesName();
  const viewer = useLightbox();
  const statusUrl = apiPath("/species/{id}/strays", { id: species.id });
  const check = useJobPoll<StrayStatus & JobStatus<unknown>>(statusUrl, { idleIntervalMs: null });
  const [closed, setClosed] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [changingAll, setChangingAll] = useState(false);
  const refresh = () => {
    reload();
    void check.refresh();
  };
  const reassign = useReassignCapture(refresh);

  // A new request from the menu starts a fresh run and opens the panel again.
  const lastRequest = useRef(startNow ? null : startRequest);
  const { start } = check;
  useEffect(() => {
    if (startRequest === lastRequest.current) return;
    lastRequest.current = startRequest;
    setClosed(false);
    setShown(PAGE);
    void start(statusUrl);
  }, [startRequest, start, statusUrl]);

  const status = check.status;
  const result = status && !status.running && !status.cancelled && !status.error ? status.result : null;
  if (closed || !status || (!status.running && !result && !status.error && !check.actionError)) return null;

  async function keep(captureIds: string[], kept: boolean) {
    await api.put(apiPath("/species/{id}/strays/kept", { id: species.id }), { captureIds, kept });
    void check.refresh();
  }

  function keepOne(stray: Stray) {
    keep([stray.captureId], true).then(
      () =>
        toast.show(t("species.strays.kept", { species: speciesName(species) }), {
          tone: "success",
          actions: [{ label: t("species.edits.undo"), onClick: () => void keep([stray.captureId], false) }],
        }),
      (err: unknown) => toast.error(errorMessage(err, t("species.strays.keepFailed"))),
    );
  }

  // One PATCH per photo, a few at a time, as the grid's bulk move does; the page stays usable.
  async function changeAll(to: SpeciesResult, ids: string[]) {
    setChangingAll(true);
    const move = (speciesId: string, captureIds: string[]) =>
      mapWithConcurrency(captureIds, 6, (id) =>
        api.patch(apiPath("/captures/{id}/reassign", { id }), { speciesId }).then(
          () => true,
          () => false,
        ),
      );
    const results = await move(to.id, ids);
    setChangingAll(false);
    const moved = ids.filter((_, i) => results[i]);
    if (moved.length < ids.length)
      toast.error(t("species.edits.reassignSomeFailed", { failed: ids.length - moved.length, total: ids.length }));
    refresh();
    if (moved.length === 0) return;
    toast.show(t("species.edits.movedMany", { count: moved.length, species: speciesName(to) }), {
      tone: "success",
      actions: [
        { label: t("species.edits.view"), onClick: () => navigate(`/species/${to.id}`) },
        {
          label: t("species.edits.undo"),
          onClick: () =>
            void move(species.id, moved).then((back) => {
              if (back.includes(false)) toast.error(t("species.edits.moveBackFailed"));
              refresh();
            }),
        },
      ],
    });
  }

  const strays = result?.strays ?? [];
  const wholeSet = result?.wholeSet ?? null;
  const withPhotos = strays.filter((s) => s.photoId);
  const slides = withPhotos.map((s) => photoSlide({ photoId: s.photoId!, captureId: s.captureId }));

  return (
    <Panel as="section" aria-labelledby="strays-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="strays-title" className="text-callout font-medium text-ink">
          {t("species.strays.title")}
        </h2>
        {!status.running && (
          <Button variant="secondary" size="sm" onClick={() => setClosed(true)}>
            {t("species.strays.done")}
          </Button>
        )}
      </div>
      <JobProgress
        compact
        status={status}
        error={check.actionError}
        showCancelled={false}
        fallbackLabel={t("species.strays.checking")}
        onCancel={() => void check.cancel("/species/strays/cancel")}
        cancelling={check.cancelling}
      />
      {result && (
        <>
          {wholeSet && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-callout text-ink">
                {t("species.strays.wholeSet", { species: speciesName(wholeSet) })}
              </p>
              <Button
                variant="primary"
                size="sm"
                loading={changingAll}
                onClick={() =>
                  void changeAll(
                    wholeSet,
                    strays.filter((s) => s.species.id === wholeSet.id).map((s) => s.captureId),
                  )
                }
              >
                {t("species.strays.changeAll", { species: speciesName(wholeSet) })}
              </Button>
            </div>
          )}
          {strays.length === 0 ? (
            <FormMessage success={t("species.strays.none", { count: result.checked })} />
          ) : (
            !wholeSet && <p className="text-callout text-ink">{t("species.strays.found", { count: strays.length })}</p>
          )}
          {strays.length > 0 && (
            <ul className="divide-y divide-line">
              {strays.slice(0, shown).map((s) => (
                <li key={s.captureId} className="flex flex-wrap items-center gap-3 py-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("species.strays.looksLike", { species: speciesName(s.species) })}
                    onClick={() => viewer.open(slides, withPhotos.indexOf(s))}
                    disabled={!s.photoId}
                    className="h-16! w-16! shrink-0 overflow-hidden p-0!"
                  >
                    {s.photoId && (
                      <ProgressiveImg
                        thumbSrc={`/api/photos/${s.photoId}/thumb`}
                        fullSrc={`/api/photos/${s.photoId}/thumb`}
                        alt=""
                        className="h-16 w-16 rounded-control object-cover"
                      />
                    )}
                  </Button>
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="text-callout break-words text-ink">
                      {t("species.strays.looksLike", { species: speciesName(s.species) })}
                    </p>
                    {s.matchPercent != null && (
                      <p className="text-footnote text-muted">
                        {t("species.strays.match", { percent: s.matchPercent })}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={t("species.strays.changeTo", { species: speciesName(s.species) })}
                      onClick={() => void reassign(s.captureId, species.id, s.species)}
                    >
                      {t("species.strays.change")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => keepOne(s)}>
                      {t("species.strays.keep")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {strays.length > shown && (
            <Button variant="ghost" size="sm" onClick={() => setShown((n) => n + PAGE)}>
              {t("species.strays.showMore")}
            </Button>
          )}
          {result.skipped > 0 && (
            <p className="text-footnote text-muted">
              {t("species.strays.skipped", { count: result.skipped, formatted: formatNumber(result.skipped) })}
            </p>
          )}
        </>
      )}
      {viewer.node}
    </Panel>
  );
}
