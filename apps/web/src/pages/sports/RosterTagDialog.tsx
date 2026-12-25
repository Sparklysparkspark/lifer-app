import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import Modal from "../../components/Modal";
import TagEditor from "../../components/TagEditor";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { ignore } from "../../lib/ignore";
import { useRosterTagging } from "./useRosterTagging";

type Added = { tag: string; ids: string[] };

const untag = (added: Added[]) =>
  Promise.all(
    added
      .filter((a) => a.ids.length > 0)
      .map((a) => api.delete(apiPath("/captures/tags", {}), { tag: a.tag, captureIds: a.ids })),
  );

/** Tags selected photos, offering the roster: `#23`, `=23=` and names give a player's tags. A chip
 *  taken off undoes its tag; closing offers Undo for everything added. */
export default function RosterTagDialog({
  photos,
  firstTeamIds,
  seasonId,
  onClose,
  onChanged,
}: {
  photos: { captureId: string; tags: string[] }[];
  firstTeamIds: readonly string[];
  seasonId: string | null;
  onClose: (tagged: boolean) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const roster = useRosterTagging(true, firstTeamIds, seasonId);
  const [added, setAdded] = useState<Added[]>([]);
  const [options, setOptions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // Writes run one after another, and Undo waits for the last, so a late add never lands after it.
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  useLayoutEffect(() => ref.current?.querySelector("input")?.focus(), []);
  useEffect(() => {
    const controller = new AbortController();
    api
      .get("/captures/tags", { signal: controller.signal })
      .then((res) => setOptions(res.tags))
      .catch(ignore("Couldn't load tags"));
    return () => controller.abort();
  }, []);

  function change(next: string[]) {
    setError(null);
    const gone = added.filter((a) => !next.includes(a.tag));
    const fresh = next.filter((tag) => !added.some((a) => a.tag === tag));
    const made: Added[] = fresh.map((tag) => ({
      tag,
      ids: photos.filter((p) => !p.tags.includes(tag)).map((p) => p.captureId),
    }));
    setAdded((prev) => [...prev.filter((a) => next.includes(a.tag)), ...made]);
    writes.current = writes.current.then(async () => {
      try {
        await untag(gone);
        for (const m of made)
          if (m.ids.length > 0) await api.patch(apiPath("/captures/tags", {}), { captureIds: m.ids, tags: [m.tag] });
      } catch (err) {
        setError(errorMessage(err, t("species.edits.addTagFailed")));
        setAdded((prev) => prev.filter((a) => !made.includes(a)));
      }
      onChanged();
    });
  }

  const close = () => {
    const done = added.filter((a) => a.ids.length > 0);
    if (done.length > 0)
      toast.show(t("sportsTeams.tagged", { count: photos.length }), {
        actions: [
          {
            label: t("common.undo"),
            onClick: () =>
              void writes.current
                .then(() => untag(done))
                .then(onChanged)
                .catch((err: unknown) => toast.error(errorMessage(err, t("sportsEvents.undoFailed")))),
          },
        ],
      });
    onClose(done.length > 0);
  };

  return (
    <Modal
      open
      onClose={close}
      title={t("gallery.select.addTagTitle", { count: photos.length })}
      description={t("sportsTeams.tagHint")}
      footer={<Button onClick={close}>{t("common.done")}</Button>}
    >
      <div ref={ref}>
        <TagEditor
          compact
          tags={added.map((a) => a.tag)}
          existingTags={options}
          onChange={change}
          {...roster}
        />
      </div>
      <FormMessage error={error} className="mt-2" />
    </Modal>
  );
}
