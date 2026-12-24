import type { Mode } from "@lifer/shared";
import type { ApiResponse } from "../../api/client";
import type { TreeNode } from "../../components/FolderTree";
import { formatList } from "../../lib/format";

export const MODE_NAMES = {
  wildlife: "library.modes.wildlife",
  vehicles: "library.modes.vehicles",
  general: "library.modes.general",
  sports: "library.modes.sports",
} as const satisfies Record<Mode, string>;

type Folder = ApiResponse<"/gallery/folders">["folders"][number];

/** The folders for the visible modes: counts summed over them, empty ones dropped, a mode marker
 *  only when more than one mode is visible, and a folder on an unplugged drive marked as such. */
export function folderNodes(
  folders: readonly Folder[],
  modes: readonly Mode[],
  modeName: (mode: Mode) => string,
  notConnected: string,
): TreeNode[] {
  const nodes: TreeNode[] = [];
  for (const f of folders) {
    const present = modes.filter((m) => (f.counts[m] ?? 0) > 0);
    const count = present.reduce((sum, m) => sum + f.counts[m], 0);
    if (count === 0) continue;
    const hint = [
      ...(modes.length > 1 ? [formatList(present.map(modeName))] : []),
      ...(f.connected ? [] : [notConnected]),
    ].join(" · ");
    nodes.push({
      key: f.key,
      parent: f.parent,
      name: f.name,
      count,
      hint: hint || undefined,
      unavailable: !f.connected,
    });
  }
  return nodes;
}
