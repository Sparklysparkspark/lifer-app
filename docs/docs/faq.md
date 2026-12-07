---
title: FAQ
description: Common questions about Lifer.
---

# Frequently asked questions

## Does Lifer upload my photos anywhere?

No. There's no Lifer cloud service. Your photos stay on your computer, your drives, or your own server. Species suggestions run on your own device. Lifer only goes online to download regions, models, the map, catalog updates and app updates, to load extra reference photos (with Small downloads) and to look things up on iNaturalist when you use those features.

## Is this a sightings log?

No. A species is **photographed** only when you've attached your own photo of it. You can **Mark as seen** species you've spotted but not photographed, to tell them apart from ones you've never met, and [import your eBird sightings](./guides/ebird-import.md) to do that in bulk. But the life list in Lifer is a photographic life list.

## What do the rarity levels mean? Is "Legendary" endangered? {#what-do-the-rarity-tiers-mean-is-legendary-endangered}

No. Rarity levels (Common, Occasional, Uncommon, Rare, Epic, Legendary) are about **how hard a species is to find and photograph** in a place: Common is seen anywhere, anytime; Occasional in the right habitat; Uncommon needs a dedicated search; Rare needs travel and patience; Epic needs a dedicated trip and some luck; Legendary is once in a lifetime. A species' IUCN conservation status is shown separately. Where there's too little data, it shows **Unrated**. Marine invertebrates and species added from iNaturalist aren't rated yet. See [Rarity tiers](./guides/collection-and-checklists.md#rarity-tiers).

## Which animals are covered?

Downloaded regions have full regional checklists and reference photos for:

- Birds, mammals and fish. The Fish download also carries sharks, rays and marine mammals.
- Reptiles, turtles and amphibians.
- Marine invertebrates: corals, jellies and anemones, echinoderms, nudibranchs, shells and marine mollusks, cephalopods, and crustaceans.

Insects, plants, fungi and anything else on iNaturalist can be added too: one species at a time, a pasted list of names, or a whole group in a place, like the spiders of Canada. See [Insects, plants and other groups](./guides/collection-and-checklists.md#other-taxa).

## Should I use the desktop app or a server?

Use the desktop app if you use one computer and want the simplest setup. Use a server if your photos live on a NAS, you want to reach your archive from several devices, or you want share links and the API. You can start on the desktop and [move to a server](./install/connect-desktop-to-server.md#migrate) later. See [Desktop app or server?](./intro.md#desktop-app-or-server)

## Will Lifer rearrange my existing photo folders?

Only if you ask it to. Photos you import are copied into Lifer's library in species folders. Your originals elsewhere aren't touched. [Trips](./guides/trips.md) only read your trip folder, and copy the photos you import into a `Wildlife` folder inside it. [Importing an existing library](./guides/importing.md#existing-library) with organizing off references photos where they are and never moves them.

## Does Lifer change my files?

For photos it stores in its library, Lifer writes species keywords, a title and your rating into the file (or an `.xmp` sidecar for RAW files), so Lightroom, digiKam and Immich can read them. The image itself is never changed. See [What Lifer reads and writes](./guides/importing.md#what-lifer-reads-and-writes).

## What if I stop using Lifer?

Your photos are ordinary files in ordinary folders, with the species written into each one. Any photo app can read them. And a fresh Lifer install pointed at the same folder can rebuild your collection from them.

## Do I need to register an external drive?

Only for the desktop app, and only if you want Lifer to save photos to it or keep track of it when it's unplugged. Register it in [Settings > Storage](./settings.md#external-drives). See [Multiple drives](./guides/library-folders.md#drives).

## Does it work offline?

Yes. Once you've downloaded regions, and optionally the models and the map, everything works without internet.

## Can more than one person use a server?

A server has one account. Anyone you give the login to sees the same library. To show photos to others without giving them access, use [share links](./guides/albums-and-sharing.md#share-links).

## Can I share from the desktop app?

Share links need a server, because they need an address other people can reach. [Connect the desktop app to a server](./install/connect-desktop-to-server.md) to use them.

## How do I undo hiding a species or not counting it?

Open **Settings > Library** and choose **Hidden species** or **Archived species**. See [Undoing hiding and archiving](./guides/collection-and-checklists.md#undoing-hide-and-archive).

## Can I script Lifer or connect it to Home Assistant?

Yes, on a server. Create a key under **Settings > Integrations > API keys** and see the [API overview](./api/overview.md) for the endpoints and permissions.

## Can I use Lifer with Immich, Lightroom or digiKam?

Yes. Point the other app at the folder where Lifer stores your photos (in Immich, add it as an external library). Lifer writes each photo's species into the file as keywords, with a `Species|<group>|<family>|<name>` hierarchy, plus its star rating and your tags, so those apps pick them up from the files. See [Keyword matching from photo tags](./guides/importing.md#keyword-matching). Keep making species changes in Lifer, since it rewrites those keywords when a photo's species changes.

A Lifer server can also bring in photos from the Immich albums you choose, keeping the originals in Immich. See [Immich](./guides/immich.md).

## Is there a Windows, Linux or Intel Mac version?

Yes. There's a Windows installer, Linux builds as a `.deb` and an AppImage, and separate downloads for Apple Silicon and Intel Macs (macOS 14 or later). See [Install the desktop app](./install/desktop.md).

## What file types and sizes can I import?

Photos in JPEG, PNG, WebP, TIFF, HEIC, AVIF, JPEG 2000 and JPEG XL, RAW files from all the major camera brands, and MP4, MOV, AVCHD (MTS and M2TS), MXF, AVI, MKV and 3GP videos. There's no size limit: big RAWs, long videos and gigapixel panoramas all work, and uploads pick up where they left off if your connection drops. See [Supported files](./guides/importing.md#supported-files).

## How much disk space does Lifer need?

Besides your photos: downloaded regions vary by country and whether you choose Full or Small (sizes are shown before downloading), the species recognition models are about 680 MB, and the offline map about 640 MB. A server with an NVIDIA GPU also downloads about 2.7 GB for [GPU acceleration](./install/hardware-acceleration.md#nvidia-downloads).

## Does Lifer use my graphics card?

Yes, when it helps. Lifer tests your GPU once and moves species recognition onto it if it gives the same results as the CPU and is faster. On a Mac or Windows there's nothing to do. On a Docker or TrueNAS server, pass the GPU into the container. See [GPU acceleration](./install/hardware-acceleration.md).
