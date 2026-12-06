import * as Sharing from "expo-sharing";
import type { App } from "./AppContext";

/** Always a display copy, which carries no location. A full-size render or kept original is never what gets shared. */
export async function shareDisplayCopy(app: Pick<App, "media">, photoId: string): Promise<void> {
  const uri = await app.media.shareable(photoId);
  if (uri && (await Sharing.isAvailableAsync()))
    await Sharing.shareAsync(uri, { mimeType: "image/webp", UTI: "public.image" });
}
