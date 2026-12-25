---
title: Immich
description: Bring photos from your Immich albums into a Lifer server, let Immich show the photos Lifer keeps, or publish finished edits to Immich from Beaver.
---

# Immich

There are two ways to use Lifer with [Immich](https://immich.app). Pick the one that matches where your photos live.

## Bring in photos from Immich albums {#link}

On a Lifer server, Lifer can bring in the photos from the Immich albums you choose. The originals stay in Immich, and Lifer keeps its own previews. The desktop app doesn't have this; use the [external library](#external-library) route instead.

1. In Immich, open **Account Settings > API Keys** and make a key with album, asset and tag permissions.
2. In Lifer, open **Settings > Integrations**.
3. Under **Immich**, enter the address you open Immich at (like `https://photos.example.com`) and the key, then click **Link**.
4. Tick the albums to bring in. Lifer starts syncing straight away.

Lifer then syncs every hour on its own. Click **Sync now** to not wait. Each photo is brought in once; a later sync reads only new ones.

- **Species**: Lifer names each photo's species from its tags, its file name, or a confident match. Photos it can't name wait in **Settings > Library**, under the photos waiting for a species, where you pick it. They're also tried again when Lifer's matching improves.
- **Skipped**: videos and RAW files aren't brought in.
- **Couldn't be brought in**: a photo that failed is tried again on the next sync, or click **Retry**.
- **Offline**: if Immich can't be reached, Lifer says so and keeps every photo it already has.
- **Species tags**: turn on **Add species tags in Immich** to tag each photo you confirm with its species, like `Lifer/Bald Eagle`. Lifer changes nothing else in Immich.

Click **Unlink** to stop. Photos already brought in stay in Lifer.

## Show Lifer's photos in Immich {#external-library}

If Lifer holds your photos (the desktop app, or a server you import into), Immich can show them without any link. In Immich, add the folder where Lifer stores your photos as an [external library](https://immich.app/docs/features/libraries). Lifer writes each photo's species into the file as keywords, so Immich can find them. See [Keyword matching from photo tags](./importing.md#keyword-matching).

## Publish finished edits to Immich {#publish}

In Beaver, [Publish](./publish.md) sends your finished edits to Immich, from the desktop app or a server. Link Immich when you add the destination. The desktop app can link an Immich on the same computer.

Publish adds photos and, if you turn it on, albums named as in your library. It reads Immich only to find photos already there, so nothing is sent twice. It changes nothing else, and archives an older copy only if you turn on **Archive replaced edits**. The API key needs `asset.upload`, `asset.update`, `asset.delete`, `album.read`, `album.create`, `albumAsset.create` and `user.read`.

On the desktop, linking Immich is only for Publish: bringing in photos from Immich albums stays on servers.
