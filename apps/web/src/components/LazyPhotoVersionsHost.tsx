import { useEffect, useState, type ComponentType } from "react";
import { photoVersionsPanel } from "../lib/photoVersions";
import { ignore } from "../lib/ignore";

// The Versions panel's code loads the first time one opens. Not lazy(), which would keep a failed
// load for the session: a failure closes the panel and the next open tries again.
export default function LazyPhotoVersionsHost() {
  const open = photoVersionsPanel.use() != null;
  const [Host, setHost] = useState<ComponentType | null>(null);
  useEffect(() => {
    if (!open || Host) return;
    import("./PhotoVersions").then(
      (m) => setHost(() => m.PhotoVersionsHost),
      (err) => {
        photoVersionsPanel.set(null);
        ignore("Couldn't load the Versions panel")(err);
      },
    );
  }, [open, Host]);
  return open && Host ? <Host /> : null;
}
