import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import Button from "../components/Button";
import Modal from "../components/Modal";
import SpeciesPicker from "../components/SpeciesPicker";
import { errorMessage } from "../lib/errorMessage";
import { useSpeciesName } from "../lib/speciesName";
import { useToast } from "./useToast";

type Target = "wildlife" | "general";

const POLL_MS = 2000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Moves photos (their version groups with them) between Wildlife and General, with the move's own
 *  Undo on the toast. Into Wildlife with no remembered species it asks for one. `speciesDialog` must
 *  be rendered by the page. */
export function useMoveMode(reload: () => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const speciesName = useSpeciesName();
  const [needSpecies, setNeedSpecies] = useState<string[] | null>(null);

  const move = useCallback(
    async (captureIds: string[], mode: Target, species?: { id: string; name?: string }): Promise<boolean> => {
      try {
        const res = await api.post("/captures/move-mode", {
          captureIds,
          mode,
          ...(species && { speciesId: species.id }),
        });
        const undo = res.undoToken
          ? [
              {
                label: t("common.undo"),
                onClick: () =>
                  void api
                    .post("/captures/move-mode/undo", { undoToken: res.undoToken! })
                    .catch((err) => toast.error(errorMessage(err, t("moveMode.undoFailed"))))
                    .then(reload),
              },
            ]
          : [];
        if (res.background) {
          // Files follow the move for a big batch; the photos are already in their new mode.
          const id = toast.show(t("moveMode.background", { count: captureIds.length }), { durationMs: null });
          reload();
          for (;;) {
            await sleep(POLL_MS);
            const status = await api.get("/captures/move-mode/status").catch(() => null);
            if (!status?.running) break;
          }
          toast.dismiss(id);
        }
        reload();
        const count = res.background ? captureIds.length : res.moved;
        const where = species?.name ?? t(mode === "general" ? "moveMode.general" : "moveMode.wildlife");
        toast.show(t("moveMode.moved", { count, where }), {
          tone: "success",
          actions: [
            ...(species ? [{ label: t("common.view"), onClick: () => navigate(`/species/${species.id}`) }] : []),
            ...undo,
          ],
        });
        return true;
      } catch (err) {
        if (mode === "wildlife" && !species && err instanceof ApiError && err.code === "species_required")
          setNeedSpecies(captureIds);
        else toast.error(errorMessage(err, t("moveMode.failed")));
        return false;
      }
    },
    [t, toast, navigate, reload],
  );

  const speciesDialog: ReactNode = needSpecies && (
    <Modal
      open
      onClose={() => setNeedSpecies(null)}
      title={t("moveMode.pickTitle", { count: needSpecies.length })}
      footer={
        <Button variant="secondary" onClick={() => setNeedSpecies(null)}>
          {t("common.cancel")}
        </Button>
      }
    >
      <SpeciesPicker
        autoFocus
        placeholder={t("gallery.select.typeSpecies")}
        onSelect={(s) => {
          const ids = needSpecies;
          setNeedSpecies(null);
          void move(ids, "wildlife", { id: s.id, name: speciesName(s) });
        }}
      />
    </Modal>
  );

  return { move, speciesDialog };
}
