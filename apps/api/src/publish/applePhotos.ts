// Apple Photos destination (MOD5-07). A stub until it's built: every call throws.
import type { PublishAdapter, PublishDestination } from "./destination.js";

export function applePhotosAdapter(_dest: PublishDestination): PublishAdapter {
  const notBuilt = () => Promise.reject(new Error("This destination is not built yet"));
  return { reachable: notBuilt, existing: notBuilt, send: notBuilt, addToAlbums: notBuilt, retire: notBuilt };
}
