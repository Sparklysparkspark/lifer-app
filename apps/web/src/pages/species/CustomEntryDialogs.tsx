import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { api, apiPath } from "../../api/client";
import Modal from "../../components/Modal";
import RenameModal from "../../components/RenameModal";
import SpeciesPicker from "../../components/SpeciesPicker";
import type { SpeciesResult } from "../../components/speciesResult";
import { useConfirm } from "../../hooks/useConfirm";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { useSpeciesName } from "../../lib/speciesName";

export type CustomEntryDialog = "rename" | "merge" | null;

// A custom entry's Rename and Move to a species dialogs. Moving takes every photo (and the seen and
// target marks) to the species picked and removes the entry, then opens that species.
export default function CustomEntryDialogs({
  species,
  open,
  onClose,
  onRenamed,
}: {
  species: { id: string; scientific_name: string; common_name: string | null };
  open: CustomEntryDialog;
  onClose: () => void;
  onRenamed: () => void;
}) {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const name = speciesName(species);

  async function merge(into: SpeciesResult) {
    const ok = await confirm({
      title: t("species.custom.mergeConfirm.title", { into: speciesName(into) }),
      message: t("species.custom.mergeConfirm.message", { name, into: speciesName(into) }),
      confirmLabel: t("species.custom.mergeConfirm.confirm"),
    });
    if (!ok) return;
    try {
      await api.post(apiPath("/species/{id}/merge", { id: species.id }), { speciesId: into.id });
      onClose();
      navigate(`/species/${into.id}`, { replace: true });
    } catch (err) {
      toast.error(errorMessage(err, t("species.custom.mergeFailed")));
    }
  }

  if (open === "rename")
    return (
      <RenameModal
        title={t("species.custom.renameTitle")}
        initialName={name}
        onCancel={onClose}
        onSave={async (next) => {
          await api.patch(apiPath("/species/{id}/custom", { id: species.id }), { name: next });
          onClose();
          onRenamed();
        }}
      />
    );
  if (open === "merge")
    return (
      <Modal
        open
        onClose={onClose}
        title={t("species.custom.mergeTitle")}
        description={t("species.custom.mergeIntro", { name })}
      >
        <SpeciesPicker
          inline
          autoFocus
          addCustom={false}
          ariaLabel={t("species.custom.mergeTitle")}
          onSelect={(r) => {
            if (r.id !== species.id) void merge(r);
          }}
        />
      </Modal>
    );
  return null;
}
