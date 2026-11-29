import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Map as MapLibreMap, Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { addMapCredits } from "./map/MapCredits";
import { token } from "../lib/mapStyle";
import { useTheme } from "../hooks/useTheme";
import { useMapAvailable } from "../hooks/useMapAvailable";
import { useLatest } from "../hooks/useLatest";
import { ensurePmtilesProtocol, pmtilesStyle } from "../lib/pmtiles";
import { SPECIES_DOWNLOADS_PATH } from "../lib/speciesDownloads";
import Button from "./Button";

const AREA = "point-picker-area";

/** Pixels a distance covers at zoom 0 (512 px tiles), for a circle drawn to scale. */
const metresAtZoom0 = (lat: number, m: number) => m / (78271.517 * Math.cos((lat * Math.PI) / 180));

/** The box around a place's area, so the whole of it is in view. */
function areaBounds(p: { lat: number; lon: number }, m: number): [[number, number], [number, number]] {
  const dLat = m / 111_320;
  const dLon = m / (111_320 * Math.cos((p.lat * Math.PI) / 180));
  return [
    [p.lon - dLon, p.lat - dLat],
    [p.lon + dLon, p.lat + dLat],
  ];
}

const WORLD_VIEW = { center: [10, 25] as [number, number], zoom: 1 };
/** About a town across: close enough to place a pin on a pond. */
const POINT_ZOOM = 11;

/** A map to click or drag a pin on, for placing photos. It needs the basemap pack to show anything
 *  but a plain background, so the typed coordinates stay the way in without it. Without onPick it
 *  only shows the pin, and with radiusM the area around it. */
export default function PointPickerMap({
  point,
  onPick,
  radiusM,
}: {
  point: { lat: number; lon: number } | null;
  onPick?: (lat: number, lon: number) => void;
  radiusM?: number;
}) {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const mapAvailable = useMapAvailable();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const onPickRef = useLatest(onPick);
  const pointRef = useLatest(point);
  const radiusRef = useLatest(radiusM);

  useEffect(() => {
    if (!containerRef.current || !mapAvailable) return;
    ensurePmtilesProtocol();
    const start = pointRef.current;
    const radius = radiusRef.current;
    const map = new MapLibreMap({
      container: containerRef.current,
      ...(start && radius ? { bounds: areaBounds(start, radius), fitBoundsOptions: { padding: 24 } } : {}),
      ...(start && !radius ? { center: [start.lon, start.lat] as [number, number], zoom: POINT_ZOOM } : {}),
      ...(!start ? WORLD_VIEW : {}),
      style: pmtilesStyle(theme === "dark" ? "dark" : "light"),
      attributionControl: false,
    });
    addMapCredits(map, { satellite: true, placeSearch: true });
    map.on("click", (e) => {
      const at = e.lngLat.wrap();
      onPickRef.current?.(at.lat, at.lng);
    });
    if (start && radius)
      map.on("load", () => {
        const accent = token("--color-accent");
        map.addSource(AREA, { type: "geojson", data: { type: "Point", coordinates: [start.lon, start.lat] } });
        // Drawn to scale at every zoom, as the Map draws a place's area.
        map.addLayer({
          id: AREA,
          type: "circle",
          source: AREA,
          paint: {
            "circle-color": accent,
            "circle-opacity": 0.08,
            "circle-radius": [
              "interpolate",
              ["exponential", 2],
              ["zoom"],
              0,
              metresAtZoom0(start.lat, radius),
              22,
              metresAtZoom0(start.lat, radius) * 2 ** 22,
            ],
            "circle-stroke-color": accent,
            "circle-stroke-opacity": 0.5,
            "circle-stroke-width": 1,
          },
        });
      });
    mapRef.current = map;
    return () => {
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [mapAvailable, theme, onPickRef, pointRef, radiusRef]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!point) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current) {
      const marker = new Marker({ draggable: !!onPickRef.current }).setLngLat([point.lon, point.lat]).addTo(map);
      marker.on("dragend", () => {
        const at = marker.getLngLat().wrap();
        onPickRef.current?.(at.lat, at.lng);
      });
      markerRef.current = marker;
    } else markerRef.current.setLngLat([point.lon, point.lat]);
    // A point set from outside (a picked town, typed coordinates) the view can't see: go there.
    // A click or drag on the map is always in view, so it never moves the map.
    if (!map.getBounds().contains([point.lon, point.lat]))
      map.easeTo({ center: [point.lon, point.lat], zoom: Math.max(map.getZoom(), POINT_ZOOM) });
  }, [point, mapAvailable, theme, onPickRef]);

  // Without the offline map there's nothing to click on but a blank box: say so instead.
  if (mapAvailable === false)
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-line bg-surface-muted p-3 text-callout text-muted">
        <p className="min-w-0 flex-1">{t(onPick ? "coordinates.noMap" : "coordinates.viewNoMap")}</p>
        <Button variant="secondary" size="sm" onClick={() => navigate(SPECIES_DOWNLOADS_PATH)}>
          {t("gallery.map.downloadBasemap")}
        </Button>
      </div>
    );
  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={t(onPick ? "coordinates.mapLabel" : "coordinates.viewMapLabel")}
      data-testid="point-picker-map"
      className="h-60 w-full overflow-hidden rounded-panel border border-line bg-surface-muted"
    />
  );
}
