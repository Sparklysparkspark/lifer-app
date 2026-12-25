import type { Mode } from "@lifer/shared";
import { useTranslation } from "react-i18next";
import { modeName } from "../lib/modeName";
import { ICONS } from "./AppSidebar";

/** A photo's mode as its sidebar symbol in a tile corner; its name is the label and tooltip. Shown only
 *  in All (useModeMarkers). It hides on a tile under 6rem wide, where it would cover the photo. */
export default function ModeMark({ mode }: { mode: Mode }) {
  const { t } = useTranslation();
  const name = modeName(t, mode);
  return (
    <span
      data-mode={mode}
      role="img"
      aria-label={name}
      title={name}
      // design-token: a scrim over the photo, as the badges in its other corners; the ring is the mode's accent.
      className="pointer-events-none absolute left-2 top-2 hidden h-5 w-5 items-center justify-center rounded-badge bg-black/60 text-white ring-1 ring-accent @[6rem]:flex"
    >
      <svg
        viewBox="0 0 24 24"
        className="h-3.5 w-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={ICONS[mode]} />
      </svg>
    </span>
  );
}
