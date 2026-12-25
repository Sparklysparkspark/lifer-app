import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath } from "../../api/client";
import Button from "../../components/Button";
import Lightbox from "../../components/Lightbox";
import Modal from "../../components/Modal";
import PhotoGrid from "../../components/PhotoGrid";
import ProgressBar from "../../components/ProgressBar";
import { SelectAllLinks } from "../../components/SelectionActionRow";
import { useModes } from "../../hooks/useModes";
import { useMoveMode } from "../../hooks/useMoveMode";
import { useSelectMode } from "../../hooks/useSelectMode";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { modeName } from "../../lib/modeName";
import { photoSlide } from "../../lib/photoSlide";
import { useApiRoute } from "../../lib/resource";
import { useAddAsGeneral } from "./setAside";

const POLL_MS = 2000;
const EMPTY: never[] = [];
const idOf = (item: { captureId: string }) => item.captureId;

// Review's "Possibly vehicles": a scan of General photos' stored vectors that only suggests. The
// user ticks which to move; nothing moves on its own. Shown only with Vehicles on.
// `whenNothing` is what the page shows instead when no section has anything, so an empty state
// never sits under a section that has something.
export default function VehicleCandidates({ whenNothing }: { whenNothing?: ReactNode }) {
  const vehicles = useModes().includes("vehicles");
  return vehicles ? <Candidates whenNothing={whenNothing} /> : <>{whenNothing}</>;
}

function Candidates({ whenNothing }: { whenNothing?: ReactNode }) {
  const { t } = useTranslation();
  const toast = useToast();
  const found = useApiRoute(apiPath("/vehicles/find", {}));
  const reload = found.reload;
  const { move, speciesDialog } = useMoveMode(() => void reload());
  const { add, adding } = useAddAsGeneral(() => void reload());
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const items = found.data?.items ?? EMPTY;
  const select = useSelectMode(items, idOf, true, { pruneToItems: true });
  const running = found.data?.scan.running ?? false;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, reload]);

  if (!found.data) return found.error ? <>{whenNothing}</> : null;
  const { scan, total, setAside } = found.data;
  const vehiclesName = modeName(t, "vehicles");

  async function call(run: () => Promise<unknown>, failed: string) {
    try {
      await run();
    } catch (err) {
      toast.error(errorMessage(err, t(failed)));
    }
    await reload();
  }

  function review() {
    // Everything ticked: the user unticks what isn't a vehicle.
    select.setSelectedIds(new Set(items.map(idOf)));
    setOpen(true);
  }

  function moveSelected() {
    const ids = [...select.selectedIds];
    setOpen(false);
    void move(ids, "vehicles");
  }

  async function dismissSelected() {
    const captureIds = [...select.selectedIds];
    await call(async () => {
      await api.post("/vehicles/find/dismiss", { captureIds });
      toast.success(t("review.vehicles.dismissed", { count: captureIds.length }));
    }, "review.vehicles.dismissFailed");
    if (captureIds.length === items.length) setOpen(false);
  }

  const start = () => void call(() => api.post("/vehicles/find"), "review.vehicles.lookFailed");
  const cancel = () => void call(() => api.post("/vehicles/find/cancel"), "review.vehicles.cancelFailed");
  const addSetAside = () => void add({ ids: setAside.ids }, "vehicles");
  const withPhoto = items.filter((i) => i.photoId);
  const hasSomething = running || !!scan.error || total > 0 || setAside.total > 0;

  return (
    <>
      <section aria-label={t("review.vehicles.title")} className="flex flex-col gap-2">
        <h2 className="text-footnote font-semibold uppercase tracking-wide text-muted">{t("review.vehicles.title")}</h2>
        {running ? (
          <div className="flex max-w-md flex-col gap-1.5">
            <div className="flex items-baseline gap-3">
              <p role="status" className="min-w-0 flex-1 text-callout text-muted">
                {t("review.vehicles.looking", { processed: scan.processed, total: scan.total })}
              </p>
              <Button variant="link" size="sm" onClick={cancel}>
                {t("common.cancel")}
              </Button>
            </div>
            <ProgressBar value={scan.total ? scan.processed / scan.total : null} label={t("review.vehicles.title")} />
          </div>
        ) : scan.error ? (
          <p role="alert" className="text-callout text-ink">
            {scan.error}{" "}
            <Button variant="link" className="text-link! underline" onClick={start}>
              {t("common.retry")}
            </Button>
          </p>
        ) : (
          total === 0 && (
            <p className="text-callout text-ink">
              {t(scan.scannedAt ? "review.vehicles.noneFound" : "review.vehicles.find")}{" "}
              <Button variant="link" className="text-link! underline" onClick={start}>
                {t(scan.scannedAt ? "review.vehicles.lookAgain" : "review.vehicles.look")}
              </Button>
            </p>
          )
        )}
        {total > 0 && (
          <p role="status" className="text-callout text-ink">
            {t("review.vehicles.found", { count: total })}{" "}
            <Button variant="link" className="text-link! underline" onClick={review}>
              {t("review.vehicles.review")}
            </Button>
          </p>
        )}
        {setAside.total > 0 && (
          <p className="text-callout text-ink">
            {t("review.vehicles.setAside", { count: setAside.total })}{" "}
            <Button variant="link" className="text-link! underline" loading={adding} onClick={addSetAside}>
              {t("review.vehicles.addSetAside")}
            </Button>
          </p>
        )}
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          size="lg"
          title={t("review.vehicles.title")}
          footerStart={
            <Button variant="secondary" disabled={select.selectedIds.size === 0} onClick={() => void dismissSelected()}>
              {t("review.vehicles.dismiss")}
            </Button>
          }
          footer={
            <>
              <Button variant="secondary" onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button disabled={select.selectedIds.size === 0} onClick={moveSelected}>
                {t("review.vehicles.move", { count: select.selectedIds.size, mode: vehiclesName })}
              </Button>
            </>
          }
        >
          <div className="mb-3 flex gap-3">
            <SelectAllLinks
              count={select.selectedIds.size}
              total={items.length}
              onSelectAll={() => select.setSelectedIds(new Set(items.map(idOf)))}
              onDeselectAll={select.clear}
            />
            {total > items.length && (
              <span className="text-footnote text-muted">
                {t("review.vehicles.shown", { shown: formatNumber(items.length), count: total })}
              </span>
            )}
          </div>
          <PhotoGrid
            items={items}
            idFor={idOf}
            tileFor={(item) => ({ ...item, alt: t("review.vehicles.title") })}
            columnWidth={160}
            select={select}
            onOpen={(i) => items[i].photoId && setViewing(withPhoto.indexOf(items[i]))}
          />
        </Modal>
        {viewing !== null && (
          <Lightbox
            slides={withPhoto.map((item) => photoSlide({ photoId: item.photoId!, captureId: item.captureId }))}
            index={viewing}
            onIndexChange={setViewing}
            onClose={() => setViewing(null)}
          />
        )}
        {speciesDialog}
      </section>
      {!hasSomething && whenNothing}
    </>
  );
}
