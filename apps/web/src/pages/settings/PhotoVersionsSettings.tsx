// Settings > Species and import > Photo versions: the folder names whose files are versions of
// the original beside them, and looking again in one folder (apps/api/src/captures/versions.ts).
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { JobStatus } from "@lifer/shared";
import { api, apiPath } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import TextField from "../../components/TextField";
import { FolderBrowser } from "../../components/FolderPicker";
import { ScopeChip } from "../../components/PhotoFiltersMenu";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useApiRoute } from "../../lib/resource";
import { docsUrl } from "../../lib/docs";
import { errorMessage } from "../../lib/errorMessage";
import { openExternal } from "../../lib/openExternal";
import { pickFolderNative } from "../../lib/pickFolderNative";
import { notifyVersionChange } from "../../lib/photoVersions";
import IdenticalCopiesReview, { type CopiesPlan, type CopyGroup } from "./IdenticalCopiesReview";
import { formatBytes } from "../../lib/format";
import { photosDeleted } from "../../lib/resource";
import { useToast } from "../../hooks/useToast";
import { SettingRow, SettingsGroup } from "./shared";

const SCAN = "/captures/versions/scan";
const COPIES = "/captures/identical-copies";
// The server takes up to 5,000 ids a call.
const CHUNK = 500;

export default function PhotoVersionsSettings() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const folders = useApiRoute(apiPath("/captures/versions/folders", {}));
  const [names, setNames] = useState<string[] | null>(null);
  const shown = names ?? folders.data?.names ?? null;
  const [draft, setDraft] = useState("");
  const duplicate = !!shown?.some((n) => n.toLowerCase() === draft.trim().toLowerCase());
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  // The pass also runs after imports; only a look started here reports what it found.
  const [lookedHere, setLookedHere] = useState(false);
  const scan = useJobPoll<JobStatus<{ linked: number; suggested: number }>>(SCAN, {
    idleIntervalMs: null,
    onFinish: () => notifyVersionChange(),
  });
  const status = scan.status;

  // Saved at once: the list is short and every change is easy to take back.
  async function save(next: string[] | null) {
    setError(null);
    const before = shown;
    if (next) setNames(next);
    try {
      const res = await api.put(apiPath("/captures/versions/folders", {}), { names: next });
      setNames(res.names);
    } catch (err) {
      setNames(before);
      setError(errorMessage(err, t("settings.versions.saveFailed")));
    }
  }
  function add(e: FormEvent) {
    e.preventDefault();
    const name = draft.trim();
    // A name already listed stays in the field with a note, rather than vanishing (W9).
    if (!name || !shown || duplicate) return;
    setDraft("");
    void save([...shown, name]);
  }

  async function look(folder: string) {
    setError(null);
    setLookedHere(await scan.start(SCAN, { folder }));
  }
  async function choose() {
    const native = await pickFolderNative();
    if (native === undefined) setBrowsing(true);
    else if (native !== null) await look(native);
  }

  const isDefault =
    !!shown &&
    !!folders.data &&
    shown.length === folders.data.defaults.length &&
    shown.every((n, i) => n === folders.data!.defaults[i]);
  const result =
    lookedHere && !status?.running && status?.finishedAt != null && !status.error && !status.cancelled && status.result;

  return (
    <SettingsGroup title={t("settings.versions.title")}>
      <SettingRow
        label={t("settings.versions.howLabel")}
        description={t("settings.versions.howDescription")}
        control={
          <Button variant="link" size="sm" onClick={() => openExternal(docsUrl("/guides/photo-versions"))}>
            {t("settings.versions.guide")}
          </Button>
        }
      />
      <SettingRow
        label={t("settings.versions.foldersLabel")}
        description={t("settings.versions.foldersDescription")}
        control={
          !isDefault && (
            <Button variant="secondary" size="sm" onClick={() => void save(null)}>
              {t("settings.versions.resetFolders")}
            </Button>
          )
        }
      >
        {shown && (
          <div className="flex flex-wrap gap-1.5" role="list" aria-label={t("settings.versions.foldersLabel")}>
            {shown.map((name) => (
              <span role="listitem" key={name} className="max-w-full">
                <ScopeChip label={name} onRemove={() => void save(shown.filter((n) => n !== name))} />
              </span>
            ))}
          </div>
        )}
        <form onSubmit={add} className="flex max-w-sm items-center gap-2">
          <TextField
            size="sm"
            value={draft}
            maxLength={60}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("settings.versions.addPlaceholder")}
            aria-label={t("settings.versions.addLabel")}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="secondary" size="sm" disabled={!draft.trim() || duplicate}>
            {t("settings.versions.add")}
          </Button>
        </form>
        {duplicate && <p className="text-footnote text-muted">{t("settings.versions.alreadyListed")}</p>}
      </SettingRow>
      <SettingRow
        label={t("settings.versions.lookLabel")}
        description={t("settings.versions.lookDescription")}
        control={
          !status?.running && (
            <Button variant="secondary" size="sm" onClick={() => void choose()} loading={scan.starting}>
              {t("settings.versions.look")}
            </Button>
          )
        }
      >
        {status?.running && (
          <JobProgress
            compact
            status={status}
            fallbackLabel={t("settings.versions.looking")}
            onCancel={() => void scan.cancel(`${SCAN}/cancel`)}
            cancelling={scan.cancelling}
          />
        )}
        {result && (
          <FormMessage
            success={
              result.linked + result.suggested === 0
                ? t("settings.versions.foundNone")
                : t("settings.versions.found", { linked: result.linked, suggested: result.suggested })
            }
          />
        )}
        {result && result.suggested > 0 && (
          <Button variant="link" size="sm" onClick={() => navigate("/import")}>
            {t("settings.versions.review")}
          </Button>
        )}
        <FormMessage error={error ?? scan.actionError} />
        {browsing && (
          <FolderBrowser
            onChoose={(p) => {
              setBrowsing(false);
              void look(p);
            }}
            onCancel={() => setBrowsing(false)}
          />
        )}
      </SettingRow>
      <IdenticalCopiesRow />
    </SettingsGroup>
  );
}

// Versions that repeat another file's picture exactly, found in the background and moved to Trash
// after the user reviews them side by side and picks which go (apps/api/src/captures/identicalCopies.ts).
function IdenticalCopiesRow() {
  const { t } = useTranslation();
  const toast = useToast();
  const look = useJobPoll<JobStatus<{ captureIds: string[]; photos: number; bytes: number; groups: CopyGroup[] }>>(
    COPIES,
    { idleIntervalMs: null },
  );
  const [lookedHere, setLookedHere] = useState(false);
  // Copies moved to Trash from this look: they leave the list, and Undo brings them back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = look.status;
  const result =
    lookedHere && !status?.running && status?.finishedAt != null && !status.error && !status.cancelled
      ? status.result
      : null;
  const groups = (result?.groups ?? [])
    .map((g) => ({ ...g, files: g.files.filter((f) => !gone.has(f.captureId)) }))
    .filter((g) => g.files.length > 1 && g.files.some((f) => f.removable));
  // Every file past the one each photo keeps.
  const left = groups.flatMap((g) => g.files.filter((f) => f.captureId !== g.keep));

  async function start() {
    setError(null);
    setGone(new Set());
    setLookedHere(await look.start(COPIES));
  }
  async function moveToTrash(plan: CopiesPlan) {
    setBusy(true);
    setError(null);
    // What the server moved, which can differ from what was asked (an edit goes in its RAW's place).
    const trashedIds: string[] = [];
    try {
      // A photo's main file going hands its versions to the file kept first.
      for (const id of plan.promote) await api.post(apiPath("/captures/{id}/versions/promote", { id }), {});
      for (let i = 0; i < plan.trash.length; i += CHUNK) {
        const res = await api.post("/captures/batch-delete", { captureIds: plan.trash.slice(i, i + CHUNK) });
        trashedIds.push(...res.trashedIds);
      }
    } catch (err) {
      setError(errorMessage(err, t("settings.versions.copies.trashFailed")));
      // Earlier chunks did go: they still leave the list and get their Undo.
      if (trashedIds.length === 0) return;
    } finally {
      setBusy(false);
    }
    const trashed = new Set(trashedIds);
    if (trashedIds.length === plan.trash.length) setReviewing(false);
    setGone((prev) => new Set([...prev, ...trashedIds]));
    photosDeleted();
    notifyVersionChange();
    toast.show(t("gallery.edits.trashed", { count: trashedIds.length }), {
      tone: "success",
      actions: [
        {
          label: t("common.undo"),
          onClick: () =>
            void (async () => {
              for (let i = 0; i < trashedIds.length; i += CHUNK)
                await api.post("/trash/restore", { captureIds: trashedIds.slice(i, i + CHUNK) });
              setGone((prev) => new Set([...prev].filter((id) => !trashed.has(id))));
              photosDeleted();
              notifyVersionChange();
            })().catch((err: unknown) =>
              toast.error(errorMessage(err, t("trash.restoreManyFailed", { count: trashedIds.length }))),
            ),
        },
      ],
    });
  }

  return (
    <SettingRow
      label={t("settings.versions.copies.label")}
      description={t("settings.versions.copies.description")}
      control={
        !status?.running && (
          <Button variant="secondary" size="sm" onClick={() => void start()} loading={look.starting}>
            {t("settings.versions.copies.look")}
          </Button>
        )
      }
    >
      {status?.running && (
        <JobProgress
          compact
          status={status}
          fallbackLabel={t("settings.versions.copies.looking")}
          onCancel={() => void look.cancel(`${COPIES}/cancel`)}
          cancelling={look.cancelling}
        />
      )}
      {result &&
        (left.length === 0 ? (
          <FormMessage success={t("settings.versions.copies.none")} />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-callout text-ink">
              {t("settings.versions.copies.found", {
                count: left.length,
                photos: groups.length,
                size: formatBytes(left.reduce((n, c) => n + c.bytes, 0)),
              })}
            </p>
            <Button variant="secondary" size="sm" onClick={() => setReviewing(true)}>
              {t("settings.versions.copies.review.open")}
            </Button>
          </div>
        ))}
      <FormMessage error={error ?? look.actionError} />
      {reviewing && groups.length > 0 && (
        <IdenticalCopiesReview
          groups={groups}
          busy={busy}
          onClose={() => setReviewing(false)}
          onConfirm={(plan) => void moveToTrash(plan)}
        />
      )}
    </SettingRow>
  );
}
