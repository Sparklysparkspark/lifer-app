import { preloadablePage } from "./preloadablePage";

// The two biggest page chunks (maplibre, recharts) load on sidebar hover, not in the launch preload.
export const StatsPage = preloadablePage(() => import("../pages/StatsPage"));
export const preloadPhotoMap = () => import("../components/PhotoMap");
