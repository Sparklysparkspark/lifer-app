---
title: Publish
description: In Beaver, send your finished edits to a folder, Immich or Apple Photos, and keep them up to date on their own.
---

# Publish

Publish sends your finished edits out of the archive and keeps them up to date. It's in Beaver, and on a server whose account has a mode other than Wildlife. Lifer itself never shows it.

Open **Settings > Publish** and click **Add destination**.

## What gets sent

Each photo sends one file: its edit. That's the JPEG (or another non-RAW version) Beaver shows for it, the same file an album export takes.

- A photo with only a RAW file isn't sent. The preview counts these.
- Videos aren't sent.
- Photos Beaver brought in from Immich aren't sent, so nothing goes back to the Immich it came from.

The copy carries the same metadata Beaver writes into your own files: capture time, place, caption, keywords and credits from your [metadata templates](./metadata-and-file-names.md). Your library is never changed. The copy is made in a temporary folder, sent, then deleted.

## Destinations

- **Folder:** a backup drive or a NAS share. **Folders inside** files each photo as your library does (**Same as my library**) or puts them all together (**One folder**). A folder inside your library isn't allowed.
- **Immich:** link your Immich server in the panel first (address and API key). Turn on **Put photos in albums** to add each photo to albums named as in your library. The desktop app can link an Immich on the same computer, such as `http://localhost:2283`.
- **Apple Photos:** on a Mac, photos are added to Photos with their keywords. The first time, macOS asks to let Beaver control Photos.

**Google Photos:** choose a folder that Google Drive for desktop syncs, and turn on its upload to Google Photos.

## What to send

Each destination has a rule:

- **Modes:** which modes' photos go.
- **Albums:** every album, or only the ones you pick.
- **Rating:** any rating, or a minimum number of stars.

**Hide sensitive locations** is on by default: sensitive species are sent without where they were taken.

## Check before the first send

A new destination sends nothing until you check. Click **Check what will be sent**. Beaver counts what would go and what's already there, without sending:

- photos to send
- photos already there (matched by content, so nothing goes twice)
- photos with only a RAW file
- photos that will go without their location
- photos on a drive that isn't connected

Click **Publish** to start. If you later widen the rule (another mode, more albums, a lower rating), Beaver asks you to check again before more photos go.

## After that

Beaver checks every 15 minutes and sends only what's new or changed: a new photo, a new edit, changed metadata or a different album. Click **Publish now** to not wait. Runs happen in the background and show in the activity tray.

If a destination can't be reached (the NAS is asleep, Immich is down), the run says why and waits. The next check catches up.

**Pause** stops sending to a destination until you turn it off.

## Nothing is deleted by default

When you edit a photo again, the new edit is added and the old copy stays. You can change that per destination:

- **Folder:** **Remove replaced files** moves the older file to the Trash. A file you changed yourself stays.
- **Immich:** **Archive replaced edits** archives the older copy. Nothing is deleted.
- **Apple Photos:** Photos can't remove a photo by script, so the older copy gets a `Replaced` keyword.

Taking photos out of the rule (an album or a mode) leaves them where they were sent.

**Remove destination** stops sending to it. What was already sent stays.

## Where it runs

A destination lives on the computer or server where you set it up, and runs there. It isn't synced. To publish from both a desktop and a server, set up a destination on each.
