---
title: Vehicles
description: In Beaver, photograph cars, aircraft, boats and trains, group them by make, model, event or car number, and keep them filed.
---

# Vehicles

Vehicles is a mode in Beaver, the Lifer app for every kind of photo. Lifer itself is Wildlife only and never shows it. Turn it on in **Settings > Modes**, or tick it at first run. Turning it on downloads nothing, and turning it off only hides it.

Everything is suggest and confirm. Beaver never reads text off a photo, so it won't read a plate or a number for you.

## Kinds and how you shoot

**Settings > Vehicles** has two choices.

- **Kinds:** Road vehicles, Aircraft, Boats and Trains. Imports look for the ones that are ticked, and at least one stays ticked. Road vehicles covers motorcycles, trucks and buses too.
- **How you shoot:** Spotter, Motorsport, Car shows, Plane spotting, Ship spotting, Train spotting or Video. This sets how the Vehicles page groups photos at first.

## How photos get here

With Vehicles on, import looks at the folder name, the file's keywords and how the photo looks. A photo it takes for a vehicle goes to Vehicles, and the rest follow your other modes. Wildlife is tried first, then Vehicles, then General. With Vehicles as the only mode on, every photo goes there.

You can also move photos yourself:

- **Move to Vehicles** is on a photo's menu and on the selection bar. With three or more modes on, **Move to** opens a list. Undo puts the photos back, and files follow.
- **Add as Vehicle photos** in Review adds photos that were left out as not wildlife.
- **Possibly vehicles** in Review looks through the General photos you already have and lists the ones that look like a vehicle, all ticked. It runs in the background and changes nothing until you press **Move to Vehicles**. **Not vehicles** stops a photo being suggested again.

## The Vehicles page

Pick **Group by**, then **Then by**: kind, make, model, variant, year, trip, or any detail such as Event, Car number or Fleet number. The list of groups shows counts and has a filter, and the photos load in pages. Search finds makes and models by name. Beaver remembers your last choice, and Back brings it back.

## Chips

Open a vehicle photo from any view and a row of chips sits under it. Each chip is something the photo shows: its make and model, then details that fit its kind, such as Operator, Livery, Registration, Fleet number, Vessel name or Car number.

- A solid chip is confirmed. A dashed chip is a suggestion, with an icon for where it came from: the folder name, keywords, how the photo looks, you, or another app. A weak guess stops at what it is sure of, such as "737?".
- A suggestion from a connected app shows with that app's name. Accepting it makes it yours and writes it to the file. Turning it down keeps a re-send from bringing it back.
- **Identify** (or **Edit**) opens a search of the built-in catalog. You can add your own make or model, add details, and apply the result to this photo, its burst or its event.
- Confirming a make and model writes `Make|` and `Model|` keywords into the file, so Lightroom and other apps see them. Typing a `Make|` or `Model|` keyword yourself links the photo to the catalog.

| Action                               | Key                |
| ------------------------------------ | ------------------ |
| Accept the suggestions that are sure | `Enter`            |
| Open Identify                        | `S`                |
| Move between chips                   | `Left` and `Right` |

Every confirm, turn down and removal has Undo.

## Entry lists

An event can have an entry list: who drives each car number. Open an event's menu and choose **Entry list**. Import a CSV with number, name, team, car and class columns, or a code replacement file, check the preview (it shows each line left out and why), then save. Saving replaces the old list, with Undo. You can export the list in either format, and **Clear list** has Undo. Lists belong to their event and your account.

Then in Identify, type `=46=` (or just `46` in the Car number field). Beaver adds Car number 46 with the driver, team and class from the event's list, and suggests the list's car if it matches the catalog. Applied to a burst or an event, it only fills frames with no other car number.

## Folders

Vehicles has its own folder layout, set in **Settings > Library > Where files go** or at first run. The presets:

- **Year and date:** `Vehicles/<year>/<date> <event or place>` (the default).
- **Make and model:** `Vehicles/<kind>/<make>/<model>`.
- **Identity:** `Vehicles/<kind>/<registration, fleet number or vessel name>`.
- **Event and car:** `Vehicles/<year>/<event>/Car <number>`, with photos outside an event filed by date.

A level with no confirmed value makes no folder. When you confirm the make and model, the file moves to its new folder in the background. See [Library folders](./library-folders.md).

## Connected apps

A [culling app](./culling-with-other-apps.md) or another connected app can send tags such as `Car|46`, `Make|Porsche` and `Event|Silverstone Trackday 2026` with its photos. They show as suggested chips. Without one, Vehicles works the same.
