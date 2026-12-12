import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { usePlaceStep } from "./usePlaceStep";
import { useToast } from "./useToast";
import { useInatConnect } from "./useInatConnect";
import { useRefreshInatStatus } from "./useInatStatus";
import { errorMessage } from "../lib/errorMessage";
import { openExternal } from "../lib/openExternal";

const POLL_MS = 1000;
// A send that finished while the window reloaded is still worth reporting this long after.
const RESUME_WINDOW_MS = 5 * 60 * 1000;
// Runs already reported in this window, by when they finished, so a page visit never repeats one.
const reported = new Set<number>();
// One poll per send, however many pages ask to follow it.
let following = false;

const sendStatus = () => api.get("/inaturalist/observations/batch/status");
type SendStatus = Awaited<ReturnType<typeof sendStatus>>;

export interface SendOptions {
  /** Only from the user's own Send anyway: skips the check for an observation already there. */
  ignoreExistingGuard?: boolean;
  /** Shows held-back sightings in place (the To send tab); otherwise a toast offers the choice. */
  onMaybeOnInat?: (groups: string[][]) => void;
}

/** Where the review list is: To send, Maybe on iNaturalist. */
export const MAYBE_ON_INAT_PATH = "/inaturalist?tab=import&show=matches";

/** Sends photos to iNaturalist as observations in the background. Plain capture ids are grouped
 *  into sightings by the server (one per species and session); `{ groups }` sends each group as
 *  exactly one observation. Photos already sent are skipped; ignored ones are sent and leave
 *  Ignored, since sending them is a choice. Resolves true when
 *  something was sent, so a grid can reload its badges. `send.resume()` picks up a send that
 *  was running (or just finished) when the window reloaded. */
export function useSendToInat() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const placeStep = usePlaceStep();
  const signIn = useInatConnect({ onError: (message) => toast.error(message) });
  const refreshStatus = useRefreshInatStatus();

  function failed(err: unknown) {
    const message = errorMessage(err, t("inaturalist.import.createFailed"));
    const code = (err as { code?: unknown } | null)?.code;
    if (code !== "inat_sign_in") return void toast.error(message);
    refreshStatus();
    toast.show(message, {
      tone: "error",
      durationMs: null,
      actions: [{ label: t("settings.integrations.connect"), onClick: () => void signIn.connect() }],
    });
  }

  // Polls the running send with its count, then says what it did.
  async function follow(opts: SendOptions): Promise<boolean> {
    following = true;
    const sending = (s: { processed: number | null; total: number | null }) =>
      s.total
        ? t("inaturalist.send.sendingCount", { done: s.processed ?? 0, total: s.total })
        : t("inaturalist.send.sending");
    const working = toast.show(t("inaturalist.send.sending"), {
      durationMs: null,
      actions: [{ label: t("common.cancel"), onClick: () => void api.post("/inaturalist/observations/batch/cancel") }],
    });
    // A dropped check (Wi-Fi, a server restart) doesn't stop the send, so a few in a row are waited out.
    let misses = 0;
    try {
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        const status = await sendStatus().catch((err: unknown) => {
          if (++misses >= 5) throw err;
          return null;
        });
        if (!status) continue;
        misses = 0;
        if (status.running) {
          toast.update?.(working, sending(status));
          continue;
        }
        toast.dismiss(working);
        return report(status, opts);
      }
    } catch (err) {
      toast.dismiss(working);
      failed(err);
      return false;
    } finally {
      following = false;
    }
  }

  function report(status: SendStatus, opts: SendOptions): boolean {
    if (status.finishedAt) reported.add(status.finishedAt);
    if (status.cancelled) return false;
    const r = status.result;
    if (status.error || !r) {
      toast.error(t("inaturalist.import.createFailed"));
      return false;
    }
    // Sightings already on iNaturalist were linked, not sent twice.
    if (r.linked > 0) toast.success(t("inaturalist.send.linkedExisting", { count: r.linked }));
    // Ones that may be there are held back, with the choice to check or send anyway.
    const held = r.maybeOnInat ?? [];
    if (held.length > 0) {
      if (opts.onMaybeOnInat) opts.onMaybeOnInat(held);
      else
        toast.show(t("inaturalist.send.maybeOnInat", { count: held.length }), {
          durationMs: null,
          actions: [
            { label: t("inaturalist.send.checkMatches"), onClick: () => navigate(MAYBE_ON_INAT_PATH) },
            {
              label: t("inaturalist.send.sendAnyway"),
              onClick: () => void send({ groups: held }, { ignoreExistingGuard: true }),
            },
          ],
        });
    }
    const failure = r.error ? { error: r.error, code: r.code } : null;
    if (r.sent === 0) {
      if (r.linked > 0 || held.length > 0) return r.linked > 0;
      if (failure) failed(failure);
      else toast.error(t("inaturalist.send.nothingToSend"));
      return false;
    }
    if (r.incomplete === 0) {
      toast.success(t("inaturalist.send.sent", { count: r.sent }));
    } else if (r.editUrl) {
      // One observation: take them straight to iNaturalist's map to place it.
      toast.success(t("inaturalist.send.sentOneIncomplete"));
      openExternal(r.editUrl);
    } else {
      toast.show(t("inaturalist.send.sentIncomplete", { count: r.sent, incomplete: r.incomplete }), {
        actions: [{ label: t("inaturalist.send.finish"), onClick: () => navigate("/inaturalist?tab=pending") }],
      });
    }
    if (r.failed > 0 && failure) failed(failure);
    return true;
  }

  async function send(target: string[] | { groups: string[][] }, opts: SendOptions = {}): Promise<boolean> {
    // Photos from the Gallery may have no location: offer a place first, never required.
    if (Array.isArray(target) && placeStep) {
      const hints = await api.post("/places/send-hints", { captureIds: target }).catch(() => null);
      if (hints && hints.withoutLocation.length > 0) {
        const chosen = await placeStep({
          captureIds: hints.withoutLocation,
          near: hints.point,
          looksLike: hints.looksLike,
          send: true,
          offerWithout: true,
        });
        if (chosen === null) return false;
      }
    }
    try {
      await api.post("/inaturalist/observations/batch", {
        ...(Array.isArray(target) ? { captureIds: target } : target),
        ...(opts.ignoreExistingGuard ? { ignoreExistingGuard: true } : {}),
      });
    } catch (err) {
      failed(err);
      return false;
    }
    return follow(opts);
  }

  /** Follows a send still running, or reports one that finished moments ago and wasn't shown. */
  async function resume(opts: SendOptions = {}): Promise<boolean> {
    if (following) return false;
    const status = await sendStatus().catch(() => null);
    if (!status) return false;
    if (status.running) return follow(opts);
    const fresh = status.finishedAt && Date.now() - status.finishedAt < RESUME_WINDOW_MS;
    if (!fresh || reported.has(status.finishedAt!)) return false;
    return report(status, opts);
  }

  return Object.assign(send, { resume });
}
