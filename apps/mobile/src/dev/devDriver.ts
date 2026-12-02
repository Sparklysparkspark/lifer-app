// Development only, never in a release bundle (App.tsx requires it behind __DEV__): lets a script move the
// simulator app and fill it with demo data by writing a command to /tmp/lifer-dev.json. Used for screenshots.
import { LogBox, Platform } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import type { App } from "../app/AppContext";
import { mediaPath, referenceId } from "../media/cache";
import { mediaDirs } from "../media/expoMedia";
import { liveZoomOrigins } from "../photos/zoomOrigin";
import { setMeta } from "../store/meta";
import { PAIRED_DEMO } from "./pairedDemo";
import { navigationRef } from "../navigation/ref";
import { seedDemo, seedExtreme } from "./demoData";

// The simulator shares the Mac's /tmp; an emulator gets the files pushed into the app's cache (adb run-as).
const DEV_DIR = Platform.OS === "android" ? new Directory(Paths.cache, "dev").uri.replace(/\/$/, "") : "file:///tmp";
const DEMO_DIR = `${DEV_DIR}/lifer-demo`;
const COMMAND_FILES = [`${DEV_DIR}/lifer-dev.json`, `${DEV_DIR}/lifer-bench-cmd.json`];
const IMAGES = 24;

interface Command {
  id: number;
  cmd: string;
  [k: string]: unknown;
}

/** Media paths are rebuilt from the app's folders, so a demo picture is copied to where the app looks. */
function place(kind: "thumb" | "phone" | "view", id: string, from: string): void {
  const to = new File(mediaPath({ dirs: mediaDirs() }, kind, id));
  if (to.exists) return;
  to.parentDirectory.create({ intermediates: true, idempotent: true });
  new File(from).copy(to);
}

async function attachImages(app: App, prefix: string, count: number): Promise<void> {
  const dir = DEMO_DIR;
  // shortcut: only the first 300 get files (an extreme library shows grey past them), enough for screenshots.
  for (let i = 0; i < Math.min(count, 300); i++)
    for (const kind of ["thumb", "phone"] as const) place(kind, `${prefix}${i}`, `${dir}/img-${i % IMAGES}.jpg`);
  await app.db.tx(async () => {
    for (let i = 0; i < count; i++) {
      const path = `${dir}/img-${i % IMAGES}.jpg`;
      for (const kind of ["thumb", "phone"] as const)
        await app.db.run(
          "INSERT OR REPLACE INTO media (photo_id, kind, path, bytes, last_used) VALUES (?, ?, ?, 1000, ?)",
          [`${prefix}${i}`, kind, path, Date.now()],
        );
    }
  });
  await app.media.load();
  app.bump();
}

async function run(app: App, c: Command, get: () => App): Promise<void> {
  const nav = navigationRef;
  const go = nav.navigate as unknown as (...a: unknown[]) => void;
  switch (c.cmd) {
    case "nav":
      go(c.name, c.params);
      break;
    case "tab":
      // Trips lives inside Albums now: select that segment, then show the tab.
      if (c.name === "Trips") await app.updateSettings({ albumsSegment: "trips" });
      go("Tabs", { screen: c.name === "Trips" ? "Albums" : c.name });
      break;
    case "back":
      if (nav.canGoBack()) nav.goBack();
      break;
    case "seed":
      if (c.kind === "extreme") {
        await seedExtreme(app.db);
        await attachImages(app, "xp", 60000);
      } else {
        await seedDemo(app.db);
        await attachImages(app, "ph", 120);
      }
      await app.chooseStandalone();
      app.bump();
      break;
    case "attach":
      await attachImages(app, c.prefix as string, Number(c.count));
      break;
    case "appearance":
      await app.updateSettings({ appearance: c.value as never });
      break;
    case "references": {
      // Reference photos for every species with none of its own, as the hub would send them.
      const rows = await app.db.all<{ scientific_name: string }>(
        "SELECT scientific_name FROM species WHERE scientific_name NOT IN (SELECT scientific_name FROM captures)",
      );
      await app.db.tx(async () => {
        for (const [i, r] of rows.entries())
          for (const kind of ["thumb", "view"] as const) {
            place(kind, referenceId(r.scientific_name), `${DEMO_DIR}/img-${i % IMAGES}.jpg`);
            await app.db.run(
              "INSERT OR REPLACE INTO media (photo_id, kind, path, bytes, last_used) VALUES (?, ?, ?, 1000, ?)",
              [referenceId(r.scientific_name), kind, `${DEMO_DIR}/img-${i % IMAGES}.jpg`, Date.now()],
            );
          }
      });
      await app.media.load();
      app.bump();
      break;
    }
    case "view":
      (globalThis as unknown as { __liferView?: { update(p: unknown): void } }).__liferView?.update(c.patch);
      break;
    case "reveal":
      for (const o of liveZoomOrigins()) o.reveal(c.photo as string);
      break;
    case "meta":
      await setMeta(app.db, c.key as string, c.value);
      app.bump();
      break;
    case "regiontree":
      await setMeta(app.db, "regionTree", c.nodes);
      app.bump();
      break;
    case "paired":
      await app.connected(PAIRED_DEMO);
      break;
    case "sync":
      void app.sync.run();
      break;
    case "embed":
      await (await import("./embedProbe")).embedProbe(c.dir as string, c.text as string);
      break;
    case "smartfake":
      await (await import("./smartFake")).smartFake(app);
      break;
    case "scroll":
      (globalThis as unknown as { __liferScroll?: { scrollTo(o: object): void } }).__liferScroll?.scrollTo({
        y: c.y,
        animated: false,
      });
      break;
    case "parity":
      go("DevParity", c.params);
      break;
    case "identifyDemo":
      await (await import("./identifyDemo")).identifyDemo(app, c);
      break;
    case "settings":
      await app.updateSettings(c.patch as never);
      break;
    case "syncbench":
      await (await import("./syncBench")).syncBench(app, get, c.label as string);
      break;
    default:
      console.warn("dev driver: unknown command", c.cmd);
  }
}

export function startDevDriver(get: () => App): () => void {
  LogBox.ignoreAllLogs(true);
  let last = 0;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    void (async () => {
      busy = true;
      try {
        const f = COMMAND_FILES.map((p) => new File(p)).find((x) => x.exists);
        if (!f) return;
        const c = JSON.parse(await f.text()) as Command;
        if (c.id > last) {
          last = c.id;
          await run(get(), c, get);
        }
      } catch (e) {
        console.warn("dev driver:", e);
      } finally {
        busy = false;
      }
    })();
  }, 400);
  return () => clearInterval(timer);
}
