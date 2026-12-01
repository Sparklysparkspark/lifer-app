// A video plays from a copy downloaded through the hub connection: a desktop's certificate is pinned
// in Lifer, which the system player can't use to stream. The few most recent stay for replays.
import { Directory, File, Paths } from "expo-file-system";
import type { HubApi } from "../sync/hubApi";
import { expoMediaFs } from "./expoMedia";

const KEEP = 3;

export async function videoFile(api: HubApi, photoId: string): Promise<string> {
  const dir = new Directory(Paths.cache, "lifer", "video");
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, `${photoId}.mp4`);
  if (file.exists && (file.size ?? 0) > 0) return file.uri;
  const part = new File(dir, `${photoId}.part`);
  // Downloaded under another name, so a stopped download is never taken for a whole video.
  await expoMediaFs.download(api.target(`/photos/${photoId}/video`), part.uri);
  part.move(file);
  const older = dir
    .list()
    .filter((f): f is File => f instanceof File && f.uri !== file.uri && f.uri.endsWith(".mp4"))
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0));
  for (const f of older.slice(KEEP - 1)) f.delete();
  return file.uri;
}
