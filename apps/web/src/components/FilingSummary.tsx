import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { setLocalSettings, useSettings } from "../hooks/useSettings";
import { errorMessage } from "../lib/errorMessage";
import {
  BROWSE,
  DETECTED_KIND_LABEL,
  chooseFolder,
  followed,
  keepDetected,
  levelWords,
  type DetectedFiling,
  type DetectedKind,
} from "../lib/filingRules";
import Button from "./Button";
import FolderList from "./FolderList";
import FolderPath from "./FolderPath";
import { FolderBrowser } from "./FolderPicker";
import FormMessage from "./FormMessage";
import InlineSpinner from "./InlineSpinner";
import Panel from "./Panel";
import WhereFilesGo from "../pages/settings/WhereFilesGo";

export type FilingChoice = "kept" | "adjust" | "layout";
const KEPT: FilingChoice = "kept";
const ADJUST: FilingChoice = "adjust";

/** A list in the reader's language ("A, B and C") with each item a React node. */
function joinList(items: ReactNode[], locale: string): ReactNode {
  const marks = items.map((_, i) => `\u0000${i}\u0000`);
  const parts = new Intl.ListFormat(locale, { type: "conjunction" }).formatToParts(marks);
  return parts.map((p, i) =>
    p.type === "element" ? <Fragment key={i}>{items[Number(p.value.slice(1, -1))]}</Fragment> : p.value,
  );
}

function where(k: DetectedKind): string {
  if (k.driveLabel) return k.driveLabel;
  return k.root
    .split(/[\\/]+/)
    .filter(Boolean)
    .slice(-2)
    .join(" › ");
}

/** What Lifer read from the picked folders, in plain words with real example paths, and the
 *  choice to keep filing that way. Keeping saves the rules; nothing moves either way. Reads once:
 *  key it by the folders to read again. */
export default function FilingSummary({
  folders,
  onChoose,
  quiet = false,
  wrap = (content) => content,
}: {
  folders: string[];
  onChoose: (choice: FilingChoice) => void;
  /** Shows nothing until there's a pattern to keep: for an offer the user didn't ask for. */
  quiet?: boolean;
  /** Frames the summary once there's one to show. */
  wrap?: (content: ReactNode) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { settings } = useSettings();
  const [found, setFound] = useState<DetectedFiling | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<FilingChoice | null>(null);

  useEffect(() => {
    let live = true;
    api
      .post("/settings/filing-rules/detect", { folders })
      .then((res) => live && setFound(res))
      .catch((err) => live && setError(errorMessage(err, t("filing.readFailed"))));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads once; the caller keys it by the folders
  }, []);
  const pickLayout = () => onChoose("layout");

  async function keep(choice: FilingChoice) {
    if (!found || !settings) return;
    setSaving(choice);
    setError(null);
    try {
      const res = await api.put("/settings/filing-rules", keepDetected(settings.filingRules, found.kinds));
      setLocalSettings({ filingRules: res.filingRules });
      onChoose(choice);
    } catch (err) {
      setError(errorMessage(err, t("settings.library.saveFailed")));
    } finally {
      setSaving(null);
    }
  }

  const kinds = found ? followed(found.kinds) : [];
  if (quiet && kinds.length === 0) return null;
  if (error) return <FormMessage error={error} />;
  if (!found)
    return (
      <p role="status" className="flex items-center gap-2 text-callout text-muted">
        <InlineSpinner size="sm" />
        {t("filing.reading")}
      </p>
    );

  if (kinds.length === 0)
    return (
      <div className="space-y-3">
        <p className="text-body text-ink">{t("filing.none")}</p>
        <Button variant="secondary" onClick={pickLayout}>
          {t("filing.pickLayout")}
        </Button>
      </div>
    );

  const pieces = kinds.map((k) => (
    <>
      {t("filing.piece", {
        kind: t(DETECTED_KIND_LABEL[k.kind]),
        levels: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(levelWords(k.levels, t)),
      })}{" "}
      {t(k.driveLabel ? "filing.on" : "filing.in")} <strong className="font-semibold">{where(k)}</strong>
      {k.since != null && ` ${t("filing.since", { year: k.since })}`}
    </>
  ));
  const examples = kinds.flatMap((k) => k.examples.slice(0, kinds.length > 1 ? 1 : 2)).slice(0, 2);
  const partly = kinds.find((k) => k.verdict === "partly");

  return wrap(
    <div className="space-y-3">
      <p className="text-body text-ink">
        {t("filing.found")} {joinList(pieces, i18n.language)}.
      </p>
      <ul aria-label={t("filing.examples")} className="space-y-1">
        {examples.map((e) => (
          <li key={e}>
            <FolderPath path={e} className="text-callout" />
          </li>
        ))}
      </ul>
      {partly && (
        <p className="text-footnote text-muted">{t("filing.partly", { percent: Math.round(partly.coverage * 100) })}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button loading={saving === KEPT} disabled={!!saving} onClick={() => void keep(KEPT)}>
          {t("filing.keep")}
        </Button>
        <Button variant="secondary" loading={saving === ADJUST} disabled={!!saving} onClick={() => void keep(ADJUST)}>
          {t("filing.adjust")}
        </Button>
        <Button variant="ghost" disabled={!!saving} onClick={pickLayout}>
          {t("filing.useLayout")}
        </Button>
      </div>
    </div>,
  );
}

/** The folders picked so far (`first` from chooseFolder) and what they say about how the user
 *  files. `onChoose` gets null once every folder is removed, else the choice and the folders. */
export function ReadMyFolders({
  first,
  onChoose,
}: {
  first: string;
  onChoose: (choice: FilingChoice | null, folders: string[]) => void;
}) {
  const { t } = useTranslation();
  const [folders, setFolders] = useState<string[]>(first === BROWSE ? [] : [first]);
  const [browsing, setBrowsing] = useState(first === BROWSE);
  const add = (p: string) => setFolders((f) => (f.includes(p) ? f : [...f, p]));

  async function more() {
    const picked = await chooseFolder();
    if (picked === BROWSE) setBrowsing(true);
    else if (picked) add(picked);
  }

  return (
    <div className="space-y-3">
      {folders.length > 0 && (
        <FolderList
          label={t("filing.folders")}
          folders={folders.map((path) => ({ path }))}
          onRemove={(path) => {
            const next = folders.filter((f) => f !== path);
            setFolders(next);
            if (next.length === 0) onChoose(null, []);
          }}
        />
      )}
      {browsing && (
        <FolderBrowser
          onChoose={(p) => {
            setBrowsing(false);
            add(p);
          }}
          onCancel={() => {
            setBrowsing(false);
            if (folders.length === 0) onChoose(null, []);
          }}
        />
      )}
      {folders.length > 0 && !browsing && (
        <>
          <Button variant="link" size="sm" onClick={() => void more()}>
            {t("filing.addFolder")}
          </Button>
          <FilingSummary key={folders.join("\n")} folders={folders} onChoose={(c) => onChoose(c, folders)} />
        </>
      )}
    </div>
  );
}

/** On Import, for a folder that looks organized while filing is still the default: keep filing
 *  new photos that way. Shows nothing for a folder without a pattern, and never holds up the import. */
export function FilingOffer({ folders, onDone }: { folders: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const [adjusting, setAdjusting] = useState(false);
  if (adjusting)
    return (
      <Panel className="space-y-3">
        <Panel grouped>
          <WhereFilesGo />
        </Panel>
        <Button variant="secondary" onClick={onDone}>
          {t("common.done")}
        </Button>
      </Panel>
    );
  return (
    <FilingSummary
      folders={folders}
      quiet
      wrap={(content) => (
        <Panel as="section" aria-label={t("filing.offerTitle")} className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-headline font-semibold text-ink">{t("filing.offerTitle")}</h3>
            <Button variant="ghost" size="sm" onClick={onDone}>
              {t("filing.notNow")}
            </Button>
          </div>
          {content}
        </Panel>
      )}
      onChoose={(choice) => (choice === "adjust" ? setAdjusting(true) : onDone())}
    />
  );
}
