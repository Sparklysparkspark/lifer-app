import { lazy, Suspense, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import Button from "../components/Button";
import FormMessage from "../components/FormMessage";
import { Spinner } from "../components/LoadingScreen";
import ManageListPage from "../components/ManageListPage";
import MapPhotoPanel from "../components/map/MapPhotoPanel";
import { useLocationJob, useSavedSpots } from "../hooks/useSavedSpots";
import { formatCoordinates } from "../lib/coordinates";

const PointPickerMap = lazy(() => import("../components/PointPickerMap"));

// One saved place: where it is, the photos filed under it, and the ones near it that aren't yet.
export default function SavedSpotPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const saved = useSavedSpots();
  // Bumped after filing, so both photo lists load again.
  const [version, setVersion] = useState(0);
  const { reload } = saved;
  const changed = useCallback(() => reload().then(() => setVersion((v) => v + 1)), [reload]);
  const job = useLocationJob(changed);
  const spot = saved.spots?.find((s) => s.id === id);
  const near = (id && saved.nearby[id]) || 0;

  return (
    <ManageListPage
      title={spot?.name ?? t("managePlaces.title")}
      backLabel={t("managePlaces.title")}
      backFallbackTo="/places"
      description={spot && (spot.locality ?? spot.regionName ?? formatCoordinates(spot.lat, spot.lon))}
      loading={!saved.spots}
      error={saved.spots && !spot ? t("savedSpots.detail.gone") : null}
      wide
    >
      {spot && (
        <>
          <Suspense fallback={<Spinner />}>
            <PointPickerMap point={{ lat: spot.lat, lon: spot.lon }} radiusM={spot.radiusM} />
          </Suspense>
          <section className="space-y-2">
            <h2 className="text-subheadline font-semibold text-ink">{t("savedSpots.detail.inPlace")}</h2>
            <MapPhotoPanel
              key={`in-${version}`}
              params={new URLSearchParams({ place: spot.name })}
              actions={[]}
              onOpenInGallery={() => navigate(`/gallery?place=${encodeURIComponent(spot.name)}`)}
              onChanged={changed}
            />
          </section>
          {near > 0 && (
            <section className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="min-w-0 flex-1 text-subheadline font-semibold text-ink">
                  {t("savedSpots.detail.nearby")}
                </h2>
                <Button
                  size="sm"
                  disabled={job.status?.running}
                  onClick={() => void job.start(`/saved-spots/${spot.id}/apply`, { nearby: true })}
                >
                  {t("savedSpots.fileNearby", { count: near })}
                </Button>
              </div>
              <FormMessage error={job.actionError} />
              <MapPhotoPanel
                key={`near-${version}`}
                params={new URLSearchParams({ nearSpotId: spot.id })}
                actions={[]}
                onChanged={changed}
              />
            </section>
          )}
        </>
      )}
    </ManageListPage>
  );
}
