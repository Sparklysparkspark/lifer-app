import { isRawVideoName } from "./photoFormats";

const stemOf = (name: string) => name.replace(/\.[^.]*$/, "").toLowerCase();

/** The files as rows, each RAW clip taking the MP4 or MOV of the same name as its proxy.
 *  shortcut: same import and same name only; a proxy from another card or a renamed one stays its own video. */
export function withProxies(files: File[]): { files: File[]; proxyOf: Map<File, File> } {
  const proxyOf = new Map<File, File>();
  const playable = files.filter((f) => /\.(mp4|mov)$/i.test(f.name));
  for (const raw of files.filter((f) => isRawVideoName(f.name))) {
    const matches = playable.filter((p) => stemOf(p.name) === stemOf(raw.name));
    if (matches.length === 1) proxyOf.set(raw, matches[0]);
  }
  const used = new Set(proxyOf.values());
  return { files: files.filter((f) => !used.has(f)), proxyOf };
}
