import { INSTALL_DEFAULT_MODES, type Mode } from "@lifer/shared";
import { useContext } from "react";
import { AuthContext } from "./useAuth";
import { useSettings } from "./useSettings";

/** The modes this account has on. The build's default until GET /settings answers, so Lifer
 * shows Wildlife from the first frame. Signed out, it asks for nothing (the request could only 401). */
export function useModes(): readonly Mode[] {
  const auth = useContext(AuthContext);
  return useSettings(auth ? auth.user != null : true).settings?.modes ?? INSTALL_DEFAULT_MODES;
}
