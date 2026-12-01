// Development only: puts offline identification on the simulator without a hub, for screenshots and
// timing. "install" copies the model and detector from the Mac and stores the parity fixture's species
// (real vectors) as the reference store; "pick" hands Identify a photo as the picker would; "status"
// shows a given state (a download in progress) without one running.
import { File } from "expo-file-system";
import { decodeFloat16 } from "@lifer/shared";
import type { App } from "../app/AppContext";
import { IMAGE_MODEL } from "../identify/offlineId";
import { vectorText } from "../identify/checks";
import { applyRefItems, type RefItem } from "../identify/refStore";
import { modelFilePath, modelFsIn } from "../search/modelFs";
import { setMeta } from "../store/meta";

const DIM = 768;
const fileUri = (p: string) => (p.startsWith("file://") ? p : `file://${p}`);

async function install(app: App, c: Record<string, unknown>): Promise<void> {
  const dir = c.fixtureDir as string;
  await modelFsIn("identify").prepare();
  for (const [name, from] of [
    ["encoder", c.encoder],
    ["detector", c.detector],
  ] as const) {
    const to = new File(fileUri(modelFilePath(name, "identify")));
    if (!to.exists) new File(fileUri(from as string)).copy(to);
  }
  const version = (c.modelVersion as string) ?? "bioclip-2-v1";
  await setMeta(app.db, IMAGE_MODEL.key, { version, files: { encoder: "dev", detector: "dev" }, complete: true });
  const manifest = JSON.parse(await new File(fileUri(`${dir}/manifest.json`)).text()) as {
    species: Array<{
      scientific_name: string;
      common_name: string | null;
      genus: string | null;
      family: string | null;
      taxon_order: string | null;
      taxon_class: string | null;
      ref_license: string | null;
      vectors: Record<
        string,
        { ref: number | null; gallery: number[]; gallery_licenses: (string | null)[]; text: number | null }
      >;
    }>;
  };
  const bytes = await new File(fileUri(`${dir}/id.f16`)).bytes();
  const halves = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  // The stored rows are float16 already: re-encoding the widened row gives the same bits.
  const row = (r: number) => vectorText(decodeFloat16(halves.subarray(r * DIM, (r + 1) * DIM)));
  const items: RefItem[] = manifest.species.map((s) => {
    const v = s.vectors.id;
    return {
      name: s.scientific_name,
      hash: "dev",
      commonName: s.common_name,
      genus: s.genus,
      family: s.family,
      order: s.taxon_order,
      taxonClass: s.taxon_class,
      refLicense: s.ref_license,
      ref: v.ref == null ? null : row(v.ref),
      gallery: v.gallery.map(row),
      galleryLicenses: v.gallery_licenses,
      text: v.text == null ? null : row(v.text),
    };
  });
  await app.db.run("DELETE FROM ref_species");
  await applyRefItems(app.db, items);
  // The species table names them, so verdicts and names read as they would from a checklist.
  await app.db.tx(async () => {
    for (const s of manifest.species)
      await app.db.run(
        `INSERT INTO species (scientific_name, common_name, taxon_class, sensitive) VALUES (?, ?, ?, 0)
         ON CONFLICT (scientific_name) DO UPDATE SET common_name = COALESCE(species.common_name, excluded.common_name)`,
        [s.scientific_name, s.common_name, s.taxon_class],
      );
  });
  await setMeta(app.db, "id.refs", { modelVersion: version, complete: true });
  await app.updateSettings({ offlineId: true });
}

export async function identifyDemo(app: App, c: Record<string, unknown>): Promise<void> {
  switch (c.action) {
    case "install":
      await install(app, c);
      break;
    case "pick":
      (globalThis as unknown as { __liferIdentify?: { pick(uri: string, meta: unknown): void } }).__liferIdentify?.pick(
        c.uri as string,
        { takenAt: null, lat: null, lon: null, ...(c.meta as object) },
      );
      return;
    case "status":
      (app.offlineId as unknown as { set(p: object): void }).set(c.patch as object);
      return;
  }
  // The setting reaches the service on the next render.
  await new Promise((r) => setTimeout(r, 100));
  await app.offlineId.load();
  app.bump();
}
