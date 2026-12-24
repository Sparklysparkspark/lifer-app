import { INSTALL_DEFAULT_MODES, type Mode } from "@lifer/shared";
import { useSettings } from "./useSettings";

/** The modes this account has on. The build's default until GET /settings answers, so Lifer
 * shows Wildlife from the first frame. */
export function useModes(): readonly Mode[] {
  return useSettings().settings?.modes ?? INSTALL_DEFAULT_MODES;
}
