import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useEscapeToClose } from "../hooks/useEscapeToClose";
import { formatNumber } from "../lib/format";
import Button from "./Button";
import UploadQueueBanner from "./UploadQueueBanner";
import CrashReportSheet from "./CrashReportSheet";
import PackDownloadTray from "./PackDownloadTray";
import TripFileMoveTray from "./TripFileMoveTray";
import MovedPhotosTray from "./MovedPhotosTray";
import FilingQueueTray from "./FilingQueueTray";
import SetupImportTray from "./SetupImportTray";
import ImportMatchingTray from "./ImportMatchingTray";
import ImportJobsTray from "./ImportJobsTray";
import ApplePhotosTray from "./ApplePhotosTray";
import EbirdImportTray from "./EbirdImportTray";
import PublishTray from "./PublishTray";
import ScheduleImportTray from "./ScheduleImportTray";
import SetAsideAddTray from "./SetAsideAddTray";

// The sidebar's slot for the trays, while a sidebar is on screen (AppSidebar renders it).
let dock: HTMLElement | null = null;
const listeners = new Set<() => void>();
const setDock = (el: HTMLElement | null) => {
  dock = el;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Where the trays sit in the sidebar, as in Mail: above its footer, scrolling when tall. */
export function StatusTrayDock() {
  return <div ref={setDock} className="max-h-[50%] shrink-0 overflow-y-auto" />;
}

// Progress of work the user started, and the crash report offer: docked in the sidebar when there
// is one, else floating bottom left behind an Activity button. Toasts use the bottom right.
export default function StatusTray() {
  const docked = useSyncExternalStore(subscribe, () => dock);
  const trays = (
    <>
      <CrashReportSheet />
      <PackDownloadTray />
      <TripFileMoveTray />
      <MovedPhotosTray />
      <FilingQueueTray />
      <SetupImportTray />
      <ImportJobsTray />
      <EbirdImportTray />
      <ImportMatchingTray />
      <ApplePhotosTray />
      <PublishTray />
      <ScheduleImportTray />
      <SetAsideAddTray />
      <UploadQueueBanner />
    </>
  );
  if (docked)
    return createPortal(<div className="flex flex-col items-start gap-2 p-2 empty:hidden">{trays}</div>, docked);
  return <FloatingTray>{trays}</FloatingTray>;
}

// Folded to its button until opened, so it never hides the page beneath.
function FloatingTray({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [count, setCount] = useState(0);
  const [focused, setFocused] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const id = useId();

  // Each tray renders nothing when idle, so the panel's children are the ones showing.
  useLayoutEffect(() => {
    const el = panelRef.current!;
    const update = () => setCount(el.childElementCount);
    update();
    const observer = new MutationObserver(update);
    observer.observe(el, { childList: true });
    return () => observer.disconnect();
  }, []);

  useEscapeToClose(() => {
    setExpanded(false);
    toggleRef.current?.focus();
  }, expanded && focused);

  return (
    <div
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
      className="pointer-events-none fixed bottom-4 left-4 z-50 flex w-[min(24rem,calc(100%-2rem))] flex-col-reverse items-start gap-2 [&>*]:pointer-events-auto"
    >
      {count > 0 && (
        <Button
          ref={toggleRef}
          variant="secondary"
          size="sm"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
          className="shadow-sm"
        >
          {t("ui.activity")} <span className="text-muted tabular-nums">{formatNumber(count)}</span>
        </Button>
      )}
      {/* Kept mounted while folded, so the trays keep polling and the count stays right. */}
      <div
        id={id}
        ref={panelRef}
        className={expanded ? "flex max-h-[60vh] w-full flex-col items-start gap-2 overflow-y-auto" : "hidden"}
      >
        {children}
      </div>
    </div>
  );
}
