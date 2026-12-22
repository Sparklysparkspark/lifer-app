// Breeds on the Domestic Dog and Domestic Cat pages, shown only once the user turns them on
// (docs/plans/domestic-animals-and-matching.md). Breeds are never species or life-list entries.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { breedsOf, MIXED_BREED, type BreedKind } from "@lifer/shared";
import { saveBreed, type Breeds } from "./useBreedGroups";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import Modal from "../../components/Modal";
import Select from "../../components/Select";
import { errorMessage } from "../../lib/errorMessage";

/** "12 of 160 breeds photographed", counting only breeds the user set or confirmed. */
export function BreedCount({ breeds }: { breeds: Breeds }) {
  const { t } = useTranslation();
  return (
    <p className="text-footnote text-muted">
      {t("species.breeds.count", { count: breeds.photographed, total: breeds.total })}
    </p>
  );
}

/** Picks one photo's breed from the list, or clears it back to Lifer's guess. */
export function BreedModal({
  speciesId,
  kind,
  captureId,
  current,
  onClose,
  onSaved,
}: {
  speciesId: string;
  kind: BreedKind;
  captureId: string;
  /** The breed set or suggested now, preselected. */
  current: { breed: string | null; suggested: boolean } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [breed, setBreed] = useState(current?.breed ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (value: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await saveBreed(speciesId, [captureId], value);
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err, t("species.breeds.saveFailed")));
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t("species.breeds.setTitle")}
      onSubmit={(e) => {
        e.preventDefault();
        if (breed) void save(breed);
      }}
      footerStart={
        current?.breed && !current.suggested ? (
          <Button variant="secondary" onClick={() => void save(null)} disabled={saving}>
            {t("species.breeds.clear")}
          </Button>
        ) : undefined
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!breed} loading={saving}>
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </>
      }
    >
      <Select
        variant="form"
        label={t("species.breeds.breed")}
        labelClassName="flex flex-col gap-1 text-footnote text-muted"
        value={breed}
        onChange={(e) => setBreed(e.target.value)}
        autoFocus
      >
        <option value="" disabled>
          {t("species.breeds.choose")}
        </option>
        {breedsOf(kind).map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
        <option value={MIXED_BREED}>{t("species.breeds.mixed")}</option>
      </Select>
      <FormMessage error={error} className="mt-2" />
    </Modal>
  );
}
