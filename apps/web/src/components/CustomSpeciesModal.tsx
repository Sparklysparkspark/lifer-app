import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ALL_TAXON_CLASSES } from "@lifer/shared";
import { api } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import { taxonClassLabel } from "../lib/speciesGroups";
import { useSpeciesName } from "../lib/speciesName";
import Button from "./Button";
import FormMessage from "./FormMessage";
import Modal from "./Modal";
import Select from "./Select";
import SpeciesPicker from "./SpeciesPicker";
import type { SpeciesResult } from "./speciesResult";
import { NameField } from "./TextField";

// Matches CUSTOM_NAME_MAX in apps/api/src/species/customSpecies.ts.
const NAME_MAX = 120;

// A custom entry for something no list has (Mallard x domestic duck, Empidonax sp.). It's filed in
// the group picked, or beside a species when one is picked, and counts like any species.
export default function CustomSpeciesModal({
  initialName,
  onClose,
  onCreated,
}: {
  initialName: string;
  onClose: () => void;
  onCreated: (species: SpeciesResult) => void;
}) {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  const [name, setName] = useState(initialName.trim().slice(0, NAME_MAX));
  const [taxonClass, setTaxonClass] = useState("");
  const [near, setNear] = useState<SpeciesResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.post<{ speciesId: string }>("/species/custom", {
        name: trimmed,
        ...(near ? { nearSpeciesId: near.id } : taxonClass ? { taxonClass } : {}),
      });
      onClose();
      onCreated({ id: res.speciesId, scientific_name: trimmed, common_name: trimmed, kind: "custom" });
    } catch (err) {
      setError(errorMessage(err, t("species.custom.createFailed")));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t("species.custom.title")}
      description={t("species.custom.intro")}
      onSubmit={(e) => void save(e)}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!name.trim()} loading={saving}>
            {t("species.custom.create")}
          </Button>
        </>
      }
    >
      <label className="block space-y-1 text-footnote text-muted">
        {t("species.custom.name")}
        <NameField
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={NAME_MAX}
          placeholder={t("species.custom.namePlaceholder")}
          autoFocus
          required
        />
      </label>
      <div className="mt-3 space-y-1 text-footnote text-muted">
        <p>{t("species.custom.near")}</p>
        {near ? (
          <div className="flex min-w-0 items-center gap-2 text-callout text-ink">
            <span className="min-w-0 break-words">{speciesName(near)}</span>
            <Button variant="ghost" size="sm" onClick={() => setNear(null)} className="ml-auto shrink-0">
              {t("species.custom.change")}
            </Button>
          </div>
        ) : (
          <SpeciesPicker
            inline
            ariaLabel={t("species.custom.near")}
            placeholder={t("species.custom.nearPlaceholder")}
            onSelect={setNear}
            addNew={false}
          />
        )}
      </div>
      {!near && (
        <Select
          variant="form"
          label={t("species.custom.group")}
          labelClassName="mt-3 block space-y-1 text-footnote text-muted"
          value={taxonClass}
          onChange={(e) => setTaxonClass(e.target.value)}
        >
          <option value="">{t("species.custom.groupOther")}</option>
          {ALL_TAXON_CLASSES.map((c) => (
            <option key={c} value={c}>
              {taxonClassLabel(c) ?? c}
            </option>
          ))}
        </Select>
      )}
      <FormMessage error={error} className="mt-2" />
    </Modal>
  );
}
