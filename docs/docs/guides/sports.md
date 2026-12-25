---
title: Sports
description: In Beaver, file games and meets by event and season, tag players from a roster, and find every photo of a player.
---

# Sports

Sports is a mode in Beaver, the Lifer app for every kind of photo. Lifer itself is Wildlife only and never shows it. Turn it on in **Settings > Modes**, or tick it at first run. Turning it on downloads nothing, and turning it off only hides it.

With Sports on, the sidebar gains **Events** and **Teams**.

## How photos get here

With Sports as the only mode on, every photo you import goes there. With other modes on, Sports is never guessed: use **Move to Sports** on a photo's menu or the selection bar, or send photos from a [culling app](./culling-with-other-apps.md) as Sports. Undo puts them back, and files follow.

## Events

An event is one game, match or meet. **Events** lists them by season, newest first, each with its date, venue, teams, score and photo count.

- **Import in the Sports view** groups new photos into events by time and place: a gap of more than 90 minutes or a move of more than 2 km starts a new one. Each group shows as "New event" with its date, venue and photo count. Name it, pick the sport, then **Create event**. You can **Merge with next**, split at a selected photo, or choose **Not now**. Nothing joins an event until you say so, and Undo covers each step.
- **Add schedule** on Events reads your league's calendar file (`.ics`) and adds its games as events before you shoot them. Import then offers each game the photos that fit it, with **Add to event**. Adding the same file again skips the games you already have.
- An event's page shows its photos, with its teams and players above them. Click a team or player to show only their photos. **Edit** changes the name, date, venue, score and season. You can merge it with another event from the same sport within a day, or split selected photos into a new event, with Undo.

## Teams and players

**Teams** lists your teams. Each team has a roster per season: a number, a name and a position for each player.

- **Import roster** reads a number and name per line, a Photo Mechanic code file, or a CSV with number, name, team and season columns. Check the preview (it shows each line left out and why), then import. You can export a roster in the same three formats.
- In any Sports photo's tag field, type a name, `#23` or `=23=`. Beaver offers the player who wears that number, the event's own teams first, and adds their `Player|`, `Number|` and `Team|` tags in one go.
- A player's page shows every photo of them across events, by season, and the teams and numbers they've had. Renaming a player renames their tags and the files' keywords, with Undo.

Tags are written into the files as keywords, so Lightroom and other apps see them. Names another app already tagged on faces in a file become the photo's players when you import it.

## Search

In the Library, the Sports view adds **Event**, **Season**, **Team** and **Player** filters. Two players show photos of either; a player and a team show photos with both. They combine with search words, such as "goal celebration".

## Stats

In the Sports view, **Stats** shows photos per event, per season and per player, top 20 first with **Show all**.

## Folders

Sports files by season and event: `Sports/<season>/<date> <event>`, such as `Sports/2026/2026-03-14 Riverside Lions v Tigers`. A photo in no event yet goes in `Sports/<season>/<date>`. Joining an event, renaming it or renaming its season moves the files in the background. See [Library folders](./library-folders.md).

## Connected apps

A [culling app](./culling-with-other-apps.md) or another connected app can send tags such as `Team|Riverside Lions`, `Player|Sam Lee` and `Number|23` with its photos. Confirmed ones join the photo's tags; suggestions wait for you. Without one, Sports works the same.

## With a server

Events, seasons, teams, rosters and tags [sync](./sync.md) like trips. A server that hasn't been updated yet keeps your photos and their tags, and Sports changes wait on this computer until it is. A Lifer desktop on the same account never shows Sports photos, events or teams.
