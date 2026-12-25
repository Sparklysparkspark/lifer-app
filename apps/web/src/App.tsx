import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useTaskbarProgress } from "./hooks/useTaskbarProgress";
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { defaultModesFor } from "@lifer/shared";
import { appBuild } from "./lib/appBuild";
import { useSettings } from "./hooks/useSettings";
import { useAuth } from "./hooks/useAuth";
import { useModes } from "./hooks/useModes";
import { useRememberViewMode, useViewMode } from "./hooks/useViewMode";
import { useViewKeys } from "./hooks/useViewKeys";
import { useLocaleSync } from "./hooks/useLocalePreference";
import WildlifeOnly from "./components/WildlifeOnly";
import LoginPage from "./pages/LoginPage";
import StatusTray from "./components/StatusTray";
import LibraryFolderBanner from "./components/LibraryFolderBanner";
import LowSpaceBanner from "./components/LowSpaceBanner";
import LibraryLocationBanner from "./components/LibraryLocationBanner";
import OfflineBanner from "./components/OfflineBanner";
import TitleBarDragRegion from "./components/TitleBarDragRegion";
import AppNav from "./components/AppNav";
import { pluginIdFromPath, useDarkChrome } from "./lib/plugins";
import { useTheme } from "./hooks/useTheme";
import PluginFrames from "./components/PluginFrames";
import AppInstallWatcher from "./components/AppInstallWatcher";
import { AppSidebar, AppToolbar, useSidebarHidden, useSidebarLayout } from "./components/AppSidebar";
import PairingConsentModal from "./components/PairingConsentModal";
import HostOpenListener from "./components/HostOpenListener";
import { BroughtOverToast } from "./pages/settings/BringOverGroup";
import UpdatesBanner from "./components/UpdatesBanner";
import { useCommandPalette } from "./hooks/useCommandPalette";
import { isTauri } from "./lib/tauri";
import { ignore } from "./lib/ignore";
import { countryBoundariesResource } from "./lib/countryBoundaries";
import SwipeBack from "./components/SwipeBack";
import { LoadingScreen } from "./components/LoadingScreen";
import { ToastProvider } from "./components/ToastProvider";
import { ConfirmProvider } from "./components/ConfirmProvider";
import { PlaceStepProvider } from "./components/PlaceStep";
import ShortcutSheet from "./components/ShortcutSheet";
import Tour from "./components/Tour";
import LazyPhotoVersionsHost from "./components/LazyPhotoVersionsHost";
import { CommandPaletteProvider } from "./components/CommandPaletteProvider";
import CrashBoundary from "./components/CrashBoundary";
import { SPECIES_DOWNLOADS_PATH } from "./lib/speciesDownloads";
import { preloadablePage } from "./lib/preloadablePage";
import { StatsPage } from "./lib/heavyPages";
import { ExplorerPage as TaxaExplorer } from "./pages/explorer/explorerPage";
import { VideoCoverFramerHost } from "./components/VideoCoverFramer";

// Every page but login loads on first visit, so opening Lifer doesn't wait for the code of 20
// pages you may never open this session. The collection, where Wildlife opens, starts loading below.
const CollectionPage = preloadablePage(() => import("./pages/CollectionPage"));
const OnboardingPage = lazy(() => import("./pages/OnboardingPage"));
const SpeciesDetailPage = preloadablePage(() => import("./pages/SpeciesDetailPage"));
const GalleryPage = preloadablePage(() => import("./pages/GalleryPage"));
const SimilarPhotosPage = lazy(() => import("./pages/SimilarPhotosPage"));
const RegionPage = lazy(() => import("./pages/RegionPage"));
const BulkImportPage = lazy(() => import("./pages/BulkImportPage"));
const LightroomImport = lazy(() => import("./pages/import/LightroomImport"));
const SettingsPage = preloadablePage(() => import("./pages/SettingsPage"));
const CollectionsPage = preloadablePage(() => import("./pages/CollectionsPage"));
const TripDetailPage = lazy(() => import("./pages/TripDetailPage"));
const EventsPage = lazy(() => import("./pages/sports/EventsPage"));
const VehiclesPage = lazy(() => import("./pages/VehiclesPage"));
const EventPage = lazy(() => import("./pages/sports/EventPage"));
const TeamsPage = lazy(() => import("./pages/sports/TeamsPage"));
const PlayerPage = lazy(() => import("./pages/sports/PlayerPage"));
const AlbumDetailPage = preloadablePage(() => import("./pages/AlbumDetailPage"));
const SharePage = lazy(() => import("./pages/SharePage"));
const ApiKeysPage = lazy(() => import("./pages/ApiKeysPage"));
const InaturalistPage = preloadablePage(() => import("./pages/InaturalistPage"));
const ArchivedSpeciesPage = lazy(() => import("./pages/ArchivedSpeciesPage"));
const HiddenSpeciesPage = lazy(() => import("./pages/HiddenSpeciesPage"));
const ArchiveHealthPage = lazy(() => import("./pages/ArchiveHealthPage"));
const SensitiveSpeciesPage = lazy(() => import("./pages/SensitiveSpeciesPage"));
const ManageTagsPage = lazy(() => import("./pages/ManageTagsPage"));
const ManagePlacesPage = lazy(() => import("./pages/ManagePlacesPage"));
const SavedSpotPage = lazy(() => import("./pages/SavedSpotPage"));
const PortfolioPage = lazy(() => import("./pages/PortfolioPage"));
const TrashedPhotosPage = lazy(() => import("./pages/TrashedPhotosPage"));
const PluginPage = lazy(() => import("./pages/PluginPage"));
const PluginOfferPage = preloadablePage(() => import("./pages/PluginOfferPage"));
const GuidePage = lazy(() => import("./pages/GuidePage"));
const ReviewPage = preloadablePage(() => import("./pages/ReviewPage"));
const YearInReviewPage = lazy(() => import("./pages/YearInReviewPage"));
const ForgotPasswordPage = lazy(() => import("./pages/ForgotPasswordPage"));

// Fetched at module load, alongside the sign-in check, so the first paint of "/" waits on nothing new.
if (defaultModesFor(appBuild()).includes("wildlife"))
  CollectionPage.preload().catch(ignore("Couldn't preload the collection"));

// A few seconds after opening, the sidebar pages' code (and in the desktop app, where it's a local
// read, the Regions map's country outlines) loads in the background, so no first visit waits on it.
// Map and Stats, the two biggest, load on sidebar hover instead (lib/heavyPages.ts).
const PRELOAD_DELAY_MS = 3000;
function usePreloadPages() {
  const wildlife = useModes().includes("wildlife");
  useEffect(() => {
    const timer = setTimeout(() => {
      const pages: (() => Promise<unknown>)[] = [
        GalleryPage.preload,
        CollectionsPage.preload,
        AlbumDetailPage.preload,
        SettingsPage.preload,
        PluginOfferPage.preload,
      ];
      if (wildlife) {
        pages.push(
          SpeciesDetailPage.preload,
          ReviewPage.preload,
          InaturalistPage.preload,
          () => import("./pages/OfflinePacksPage"),
          TaxaExplorer.preload,
        );
      }
      for (const load of pages) load().catch(ignore("Couldn't preload a page"));
      if (wildlife && isTauri())
        countryBoundariesResource.load().catch(ignore("Couldn't preload the country outlines"));
    }, PRELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wildlife]);
}

// Where the app opens: the collection in Wildlife, else the gallery.
function Home() {
  const wildlife = useViewMode().view === "wildlife";
  const { settings } = useSettings(appBuild() === "beaver");
  // Beaver asks what you photograph before showing anything.
  if (appBuild() === "beaver" && !settings) return null;
  if (settings && !settings.modesChosen && appBuild() === "beaver") return <Navigate to="/onboarding" replace />;
  return wildlife ? <CollectionPage /> : <Navigate to="/gallery" replace />;
}

// Shown only if a page's code takes a moment to arrive, so fast loads don't flash a spinner.
function PageLoading() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 250);
    return () => clearTimeout(t);
  }, []);
  return show ? <LoadingScreen /> : null;
}

// The status pills shown on every page read signed-in API routes (settings, pack updates).
// Mounting them only once a session exists keeps the login,
// password reset and share pages from firing requests that can only 401.
function SignedInStatus() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <>
      <LocaleSync />
      <StatusTray />
    </>
  );
}

// Applies the account's interface language once settings load (see hooks/useLocalePreference.ts).
function LocaleSync() {
  useLocaleSync();
  return null;
}

// A page that moved: old links, bookmarks and history entries land on its new home, with their
// query (the packs page's ?missing=) and back-link state.
function MovedTo({ to }: { to: string }) {
  const location = useLocation();
  const [path, hash] = to.split("#");
  return <Navigate to={path + location.search + (hash ? `#${hash}` : location.hash)} state={location.state} replace />;
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function TaskbarProgress() {
  useTaskbarProgress(true);
  return null;
}

// The desktop app's View and File menu items (menu.rs): go to a page, or open search.
function MenuCommands({ onToggleSidebar }: { onToggleSidebar: () => void }) {
  const navigate = useNavigate();
  const { open } = useCommandPalette();
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const unlisten: Array<() => void> = [];
    import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const fns = await Promise.all([
          listen<string>("menu:navigate", (e) => navigate(e.payload)),
          listen("menu:search", () => open()),
          listen("menu:toggle-sidebar", () => onToggleSidebar()),
        ]);
        if (cancelled) fns.forEach((fn) => fn());
        else unlisten.push(...fns);
      })
      .catch(ignore("Couldn't listen for menu commands"));
    return () => {
      cancelled = true;
      unlisten.forEach((fn) => fn());
    };
  }, [navigate, open, onToggleSidebar]);
  return null;
}

// Every signed-in page gets the app's navigation: a sidebar and toolbar in the desktop app, the
// top nav in a browser (or a narrow desktop window). Its own Suspense keeps the navigation up
// while a page's code loads. Login, onboarding, password reset and share links skip it.
function AppLayout() {
  const sidebar = useSidebarLayout();
  const { pathname } = useLocation();
  const [sidebarHidden, toggleSidebar] = useSidebarHidden();
  usePreloadPages();
  // Marks <html> for index.css and TitleBarDragRegion, only while this layout is on screen.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-sidebar-layout", sidebar);
    return () => document.documentElement.removeAttribute("data-sidebar-layout");
  }, [sidebar]);
  // Also sets data-mode on <html> in Beaver, for the view's accent.
  const view = useRememberViewMode();
  useViewKeys();
  const darkChrome = useDarkChrome();
  const { theme } = useTheme();
  // Dark on <html> too, so portaled dialogs, menus and toasts follow; the saved theme is untouched.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-dark-chrome", darkChrome);
    root.classList.toggle("dark", darkChrome || theme === "dark");
    return () => {
      root.removeAttribute("data-dark-chrome");
      root.classList.toggle("dark", theme === "dark");
    };
  }, [darkChrome, theme]);
  // Keyed by the view, so a switch opens the page afresh with that view's own kept answers.
  const page = (
    <CrashBoundary key={view} resetKey={pathname}>
      <Suspense fallback={<PageLoading />}>
        <Outlet />
      </Suspense>
    </CrashBoundary>
  );
  return (
    <RequireAuth>
      <CommandPaletteProvider>
        <MenuCommands onToggleSidebar={toggleSidebar} />
        <ShortcutSheet />
        <Tour />
        <LazyPhotoVersionsHost />
        {isTauri() && <PairingConsentModal />}
        {isTauri() && <HostOpenListener />}
        {isTauri() && <TaskbarProgress />}
        {isTauri() && <BroughtOverToast />}
        {/* Browsers have their own swipe back; apps use horizontal swipes themselves. */}
        {window.liferSetup && pluginIdFromPath(pathname) === null && <SwipeBack />}
        {/* One tree for both layouts, so resizing across the breakpoint keeps the page mounted. */}
        <div className={`app-shell flex min-h-screen bg-canvas text-ink ${sidebar ? "" : "flex-col"}`}>
          {sidebar && !sidebarHidden && <AppSidebar />}
          <div className={sidebar ? "flex min-w-0 flex-1 flex-col" : "contents"}>
            {sidebar ? (
              <>
                <AppToolbar sidebarHidden={sidebarHidden} onToggleSidebar={toggleSidebar} />
                <UpdatesBanner />
              </>
            ) : (
              <AppNav />
            )}
            {/* Docked in the layout, so it never covers page controls, onboarding or viewers. */}
            <OfflineBanner />
            <LibraryFolderBanner />
            <LowSpaceBanner />
            <LibraryLocationBanner />
            {page}
            {/* Started apps' frames live here, not in their page, so they survive navigation. */}
            <PluginFrames />
            <AppInstallWatcher />
          </div>
        </div>
      </CommandPaletteProvider>
    </RequireAuth>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <PlaceStepProvider>
          <TitleBarDragRegion />
          <SignedInStatus />
          <VideoCoverFramerHost />
          <Suspense fallback={<PageLoading />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/onboarding"
                element={
                  <RequireAuth>
                    <OnboardingPage />
                  </RequireAuth>
                }
              />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/share/:token" element={<SharePage />} />
              <Route element={<AppLayout />}>
                <Route path="/" element={<Home />} />
                <Route
                  path="/species/:id"
                  element={
                    <WildlifeOnly>
                      <SpeciesDetailPage />
                    </WildlifeOnly>
                  }
                />
                <Route path="/gallery" element={<GalleryPage />} />
                <Route path="/gallery/similar" element={<SimilarPhotosPage />} />
                <Route path="/stats" element={<StatsPage />} />
                <Route
                  path="/region/:id"
                  element={
                    <WildlifeOnly>
                      <RegionPage />
                    </WildlifeOnly>
                  }
                />
                <Route path="/import" element={<BulkImportPage />} />
                <Route path="/import/lightroom" element={<LightroomImport />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/settings/:groupId" element={<SettingsPage />} />
                <Route
                  path={SPECIES_DOWNLOADS_PATH}
                  element={
                    <WildlifeOnly>
                      <SettingsPage subpage="downloads" />
                    </WildlifeOnly>
                  }
                />
                <Route path="/settings/regions" element={<MovedTo to={SPECIES_DOWNLOADS_PATH} />} />
                <Route path="/trash" element={<TrashedPhotosPage />} />
                <Route path="/offline-packs" element={<MovedTo to={SPECIES_DOWNLOADS_PATH} />} />
                <Route path="/trips" element={<MovedTo to="/albums?view=trips" />} />
                <Route path="/trips/:id" element={<TripDetailPage />} />
                <Route path="/vehicles" element={<VehiclesPage />} />
                <Route path="/sports" element={<EventsPage />} />
                <Route path="/sports/events/:id" element={<EventPage />} />
                <Route path="/sports/teams" element={<TeamsPage />} />
                <Route path="/sports/teams/:id" element={<TeamsPage />} />
                <Route path="/sports/players/:id" element={<PlayerPage />} />
                <Route path="/albums" element={<CollectionsPage />} />
                <Route path="/albums/:id" element={<AlbumDetailPage />} />
                <Route path="/settings/api-keys" element={<ApiKeysPage />} />
                <Route
                  path="/inaturalist"
                  element={
                    <WildlifeOnly>
                      <InaturalistPage />
                    </WildlifeOnly>
                  }
                />
                <Route
                  path="/archived"
                  element={
                    <WildlifeOnly>
                      <ArchivedSpeciesPage />
                    </WildlifeOnly>
                  }
                />
                <Route
                  path="/hidden-species"
                  element={
                    <WildlifeOnly>
                      <HiddenSpeciesPage />
                    </WildlifeOnly>
                  }
                />
                <Route path="/archive-health" element={<ArchiveHealthPage />} />
                <Route
                  path="/sensitive-species"
                  element={
                    <WildlifeOnly>
                      <SensitiveSpeciesPage />
                    </WildlifeOnly>
                  }
                />
                <Route path="/tags" element={<ManageTagsPage />} />
                <Route path="/places" element={<ManagePlacesPage />} />
                <Route path="/places/spots/:id" element={<SavedSpotPage />} />
                <Route path="/portfolio" element={<PortfolioPage />} />
                <Route path="/apps/offer/:id" element={<PluginOfferPage />} />
                <Route path="/apps/:id" element={<PluginPage />} />
                <Route path="/guide" element={<GuidePage />} />
                <Route path="/review" element={<ReviewPage />} />
                <Route
                  path="/year-in-review"
                  element={
                    <WildlifeOnly>
                      <YearInReviewPage />
                    </WildlifeOnly>
                  }
                />
                <Route
                  path="/explore"
                  element={
                    <WildlifeOnly>
                      <TaxaExplorer />
                    </WildlifeOnly>
                  }
                />
              </Route>
            </Routes>
          </Suspense>
        </PlaceStepProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
