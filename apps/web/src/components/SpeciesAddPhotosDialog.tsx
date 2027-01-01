import { useState } from "react";
import { useTranslation } from "react-i18next";
import Modal from "./Modal";
import Button from "./Button";
import PhotoImportRows from "./PhotoImportRows";
import RawUpload from "./RawUpload";
import { VolumeDestinationPicker } from "./VolumeDestinationPicker";
import { useVolumeDestination } from "../hooks/useVolumeDestination";
import type { SpeciesResult } from "./speciesResult";

/** Files and folders dropped on a species (its card or its page), for the dialog to add. */
export type SpeciesDrop = { files: File[]; folders: string[] };

/** A species' Import dialog: every photo starts as this species, on the drive most of its photos use. */
export default function SpeciesAddPhotosDialog({
  open,
  onClose,
  species,
  regionId,
  drop,
  onImported,
  onRawFiled,
}: {
  open: boolean;
  onClose: () => void;
  species: SpeciesResult;
  regionId?: string | null;
  drop?: SpeciesDrop;
  onImported?: () => void;
  onRawFiled?: () => void;
}) {
  const { t } = useTranslation();
  // The dialog's footer, where its Import button goes.
  const [importActions, setImportActions] = useState<HTMLSpanElement | null>(null);
  const volumeDestination = useVolumeDestination(species.id);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("species.detail.upload")}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <span ref={setImportActions} className="contents" />
        </>
      }
    >
      <div className="space-y-4">
        <VolumeDestinationPicker {...volumeDestination} />
        {/* The review keeps this species as each photo's pick and offers a disagreeing match. */}
        <PhotoImportRows
          presetSpecies={species}
          actionsTarget={importActions}
          volumeId={volumeDestination.volumeId || undefined}
          suggestedRegionId={regionId}
          drop={drop}
          onImported={onImported}
          // Uploads carry on in the background, so the dialog closes once every photo is going.
          onImportStarted={(everyRowIncluded) => everyRowIncluded && onClose()}
        />
        <div className="border-t border-line pt-4">
          <RawUpload speciesId={species.id} volumeId={volumeDestination.volumeId} onFiled={onRawFiled} />
        </div>
      </div>
    </Modal>
  );
}

/** The label over a species while files are dragged onto it. */
export function SpeciesDropLabel({ name, className = "" }: { name: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={`max-w-full truncate rounded-badge bg-accent px-2 py-1 text-footnote font-medium text-accent-fg shadow ${className}`}
    >
      {t("speciesCard.dropToAdd", { name })}
    </span>
  );
}
