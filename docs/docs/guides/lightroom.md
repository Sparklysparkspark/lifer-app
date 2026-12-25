---
title: Lifer for Lightroom Classic
description: A free Lightroom Classic plugin that identifies species and players, tags photos, sends photos to the app, publishes edits as versions, and keeps Lightroom and the app in step.
---

# Lifer for Lightroom Classic

This guide says Lifer. Beaver, the Lifer app for every kind of photo, has the same plugin under its own name: its menu items and the plugin say Beaver, and everything below works the same unless a section says which mode it is for.

The plugin for Lightroom Classic does these things:

- **Tag selection** adds a species, event, team, player or tag to the photos you selected as a keyword.
- **Identify** asks the app which species (and, in Sports, which players) are in each photo you selected, and adds the ones you confirm as keywords.
- **Send selection** adds the photos you selected to the app where they are. Your Lightroom photos aren't changed.
- **A publish service** sends your edited versions to the app.
- **Keep in step** brings keywords, ratings, flags and places across in both directions, and puts new photos, the Trash and your picked albums into Lightroom.

The plugin only talks to your own app: the one on this computer, or your own server. It never contacts anything else. It can see your species list, events and tags, add photos, ask the app to identify photos, put tags and species on photos the app holds, and tell it the species you confirmed. It can't change your library otherwise.

## Menu names

Lightroom shows the app's name in each title, and Beaver's two wildlife-specific titles are shorter because the plugin works with more than species there.

| In Lifer                               | In Beaver                     | Where                    |
| -------------------------------------- | ----------------------------- | ------------------------ |
| **Identify species with Lifer**        | **Identify with Beaver**      | Library > Plug-in Extras |
| **Tag selection with a Lifer species** | **Tag selection with Beaver** | Library > Plug-in Extras |
| **Send selection to Lifer**            | **Send selection to Beaver**  | Library > Plug-in Extras |
| **Connect to Lifer**                   | **Connect to Beaver**         | Library > Plug-in Extras |
| **Sync with Lifer now**                | **Sync with Beaver now**      | File > Plug-in Extras    |

## Install

In the Lifer app on a Mac or Windows computer, click **Install plugin** in **Settings > Integrations > Connected apps**, or at the bottom of **Import > Lightroom Classic catalogue**. Lifer puts the plugin in Lightroom's own plug-in folder, and updates it there when a newer Lifer brings a newer plugin.

Then restart Lightroom Classic. If **Library > Plug-in Extras** doesn't list Lifer, turn it on in **File > Plug-in Manager**.

If Lifer says it can't write to the folder, that folder belongs to another account on your computer. Give your account access to it and try again, or install the plugin by hand:

1. Download `Lifer-Lightroom-Classic-plugin.zip` from the [latest release](https://github.com/Sparklysparkspark/lifer-app/releases/latest) and unzip it. You get a folder called `lifer.lrplugin`.
2. In Lightroom Classic, choose **File > Plug-in Manager**, click **Add**, and pick the `lifer.lrplugin` folder.

Keep that folder where it is. Lightroom loads the plugin from it each time it starts.

## Connect

1. Open Lifer, then in Lightroom choose **Library > Plug-in Extras > Connect to Lifer**.
2. Leave the address as it is for the Lifer app on this computer, and click **Connect**.
3. Lifer shows a window asking if you want to allow the plugin. Check that the code matches the one in Lightroom, then choose **Allow**.

For your own Lifer server, type its address and, in the server's **Settings > Integrations > Connected apps**, under **Connect an app** click **Show code** and type that code into the plugin.

Lightroom keeps the connection in your computer's password store. To disconnect, remove the plugin in Settings > Integrations > Connected apps in Lifer.

## Tag selection

1. Select photos in Lightroom's Library.
2. Choose **Tag selection** from Library > Plug-in Extras.
3. Type part of a name, pick it, and click **Tag**.

What the picker lists depends on the modes that are on:

| Mode                      | The picker offers                                                               | Filed under (default)       |
| ------------------------- | ------------------------------------------------------------------------------- | --------------------------- |
| Wildlife                  | Your species, by scientific name, with the status keywords and rating box below | Species                     |
| Vehicles, General, Sports | Your events and tags                                                            | Events, or the tag as it is |
| Sports                    | Also your teams and players (a shirt number finds a player, so `#23` works)     | Teams, Players              |

In Lifer, which is Wildlife only, the picker is the species list. With Wildlife and another mode on, one picker lists everything.

An event, team, player or tag is also put on the matching photos the app holds, found by their file path, as one change you can undo in **Settings > Integrations > Connected apps**. The plugin says how many of the selected photos the app doesn't hold yet. A species keyword stays in Lightroom: **Identify** is how the app learns a species.

You can choose how the keywords are filed in **File > Plug-in Manager** (under the app's name): in a list (Species > Ardea herodias), or flat (Ardea herodias). Species keywords use the scientific name, which is also what the app writes into its own files, so it matches the species again when the photos come back.

| Keyword                  | Added when                                                                       |
| ------------------------ | -------------------------------------------------------------------------------- |
| **lifer**                | You haven't photographed the species yet                                         |
| **target**               | The species is one of your targets                                               |
| **needs a better photo** | You've photographed the species, but your best photo is under 3 stars or unrated |

Tick **Give unrated photos Lifer's best star rating for this species** to also copy that rating onto selected photos that have none.

## Identify

1. Select photos in Lightroom's Library.
2. Choose **Identify** from Library > Plug-in Extras. If some photos have no location, choose **Where were these taken?** from your downloaded countries, or **Not sure**. Lightroom shows the progress, and you can cancel and still review what's done.
3. Each photo shows Lifer's best match, like **Bald Eagle 92% (new for your life list)**. Pick another from the list, or **Search...** your life list or a scientific name. When Lifer isn't sure it says **Probably a Haliaeetus**, and the photo isn't ticked.
4. Tick **Apply** for the ones you agree with, then click **Apply**.

With more than 50 photos, Lifer offers to apply its confident matches straight away and lists only the rest.

The keywords follow the way you already file species: if you have **Animals > Birds > Herons > Great Blue Heron**, a Great Egret goes beside it; if you use scientific names, new ones do too. With no species keywords yet, they go under **Species** with the common name, and the scientific name as a synonym.

The Lifer app on this computer reads the original file where it is. A server, or a file Lifer can't read, gets a small JPEG Lightroom makes, which Lifer deletes once it has an answer. Lifer only suggests species found where the photo was taken: from its GPS, else Lifer's own place for it, else Lightroom's **Country** and **State / Province** fields, else your answer to **Where were these taken?** A keyword, file name or folder that names one species, like a **Red Fox** folder, puts it first. A photo Lifer already has shows its species first, as **In Lifer: Red Fox**. Nothing is imported. For photos Lifer already has, it takes the species you confirmed, unless you chose a different one in Lifer yourself.

**Players (Sports mode).** With Sports on, each photo also lists the players the app has already named in it, from the face regions in its file, Lightroom's People, or roster tagging. They are ticked, and **Apply** writes them as keywords under your Players keyword. Only names come across, never faces or boxes. A Sports account without Wildlife is asked only about players. With Sports off, nothing changes.

Identifying species needs the app's species-matching model, downloaded in its Settings.

## Send selection

Choose **Send selection** from Library > Plug-in Extras and confirm. The app adds the photos in the background, where they are, without copying them, so you can carry on working in both apps. Folders are kept, and a drive it doesn't know yet is added. A virtual copy sends its original, and files Lightroom can't find are listed and left out. Up to 10,000 photos at a time.

Photos the app already holds a copy of are left out, and the plugin says how many. To use Lightroom's files for those, read the catalogue on the app's **Import > Lightroom Classic catalogue** page.

This works with the app on this computer. For a server, use its own import page.

## Publish service

Lightroom's **Publish Services** panel lists a service named for the app. Make a collection in it, add photos, and click **Publish**.

- Each photo is rendered into the folder the app's edits rule gives it, and shows in the app as a version of its original. See [Photo versions](./photo-versions.md).
- Publishing again replaces that file in place. A virtual copy publishes as its own version, named with its copy name.
- Removing a photo from the service moves its version to the app's Trash.
- If the drive for edits isn't connected, that photo fails with a sentence instead of publishing.

Desktop only. A server says so in the service's settings.

## Keep in step

Keep in step keeps a Lightroom catalogue and the app matching without you running anything. Turn it on in **Settings > Integrations** or on the Lightroom import page, once the catalogue has been read. The first time, the app shows what it will add to Lightroom, as a number of keywords on a number of photos, and writes nothing until you agree. Desktop only.

**Lightroom to the app.** The app reads the catalogue again when Lightroom has finished with it. Keywords, ratings, flags and places change the app's photos. In Sports, named faces in Lightroom's People become confirmed players. A re-read replaces only the players it read before and keeps the ones you set.

**The app to Lightroom.** The plugin asks the app for changes every two minutes while Lightroom is open, and when you choose **File > Plug-in Extras > Sync with the app now**. It writes them into the catalogue in one step, which Lightroom's Edit > Undo takes back. A change made while Lightroom is closed waits for the next start. The app also writes coordinates and the title, headline, caption and credit, as its file writes do (never a private place's or a sensitive species'). Lifer's orange, gray, black and white labels have no Lightroom label and leave Lightroom's as it is. While a catalogue is kept in step, the app doesn't write into its photos' files.

**Where each keyword lives.** In **Keywords in Lightroom**, choose the keyword each kind sits under, using your own keywords if you have them. Only the kinds of modes that are on are listed.

| Kind    | Default keyword | Mode                       |
| ------- | --------------- | -------------------------- |
| Species | Species         | Wildlife                   |
| Events  | Events          | Every mode except Wildlife |
| Teams   | Teams           | Sports                     |
| Players | Players         | Sports                     |
| Places  | Places          | All                        |

Other facets, like **Car number > 46**, come back as that facet. Anything else is a plain tag. A keyword the app writes under **Lifer** (like "lifer" and "target") never comes back. Tick keywords you want the app to never read, and they stay in Lightroom only.

**When both sides change.**

| What                                       | What happens                                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| A field changed in both                    | The newest change wins. A tie goes to Lightroom.                                                    |
| Species                                    | A species you confirmed in the app beats a Lightroom keyword. A keyword beats an unconfirmed guess. |
| Keywords and tags                          | Added from both sides. Only ones sync carried or you removed in the app come off the other side.    |
| An unknown species name                    | Stays a plain tag. The app never makes a species from a keyword.                                    |
| A photo with two events                    | The newest event is kept and the other named in **Recent changes**.                                 |
| A photo in a trip                          | Keeps its trip. Trips aren't mapped.                                                                |
| Removals of many keywords                  | More than 500 at once, or a very large share of your tags, pause that direction and ask first.      |
| One event merged into another in Lightroom | Waits for you to choose **Merge**.                                                                  |

**Apply or Skip.** A paused read or write shows in **Recent changes** as "Lightroom would take 600 keywords off 40 photos", with **Apply** and **Skip**. From the app to Lightroom the plugin asks too: **Take them off** or **Keep them**, and syncing waits until you choose in the app. **Recent changes** also lists each read, with **Undo**, plus new events and photos given two events.

**New photos, the Trash and albums.** With Keep in step on:

- Photos you import after agreeing are added to the catalogue, if the file is in one of its folders (inside your chosen folders if you chose some). A new photo goes into the chosen collection that holds most of its folder's photos. No collection is made otherwise, and the photos you had before aren't added.
- A photo you move to the app's Trash is rejected in Lightroom and added to a collection called **Deleted in Lifer** (or Beaver). Restoring it undoes both. Files are never deleted.
- In **Albums in Lightroom**, pick albums to keep as collections. They go in one collection set, named for the app unless you rename it, and members are added and taken off as the album changes.

## Good to know

- Lightroom Classic has no way for a plugin to run after an import, so Tag, Identify and Send run when you choose them from the menu. Keep in step runs by itself while Lightroom is open.
- **Tag selection** adds scientific names for species only: a species' common name belongs to the catalog. **Identify** uses the names in the app's answer.
