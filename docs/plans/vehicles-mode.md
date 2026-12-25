# Vehicles mode: cars, aircraft, boats and trains in Lifer

Status: plan, for approval. Written 2026-12-21, reworked 2026-12-24 for the split with a culling app. Prefix
`VEH-`. No app code yet.

**Status, 2026-12-25: VEH-1 is done in Beaver** as MOD-6 ([plan](./mod-6-implementation.md), guide
`docs/docs/guides/vehicles.md`). Trains joined the kinds (cars, aircraft, boats, trains) and the starter catalog,
with a Train spotting preset. The `vehicles-mode` branch is superseded: it was ported, not merged, and stays
read only.

Since this was written the owner chose one archive app with modes ([modular-photo-apps.md](./modular-photo-apps.md)):
the combined app is **Beaver**, and its vehicles mode is named **Clutch** (slate blue `#4a6a8a`). Standalone Lifer
stays wildlife only. Where this plan says "Lifer" for vehicles, read the Vehicles mode of that combined app.

**Split with a culling app (owner decision, 2026-12-24).** Fast identification while culling (race numbers, make
and model, team kit) belongs to the culling app, which sends what it found as facet tags through the public import
API ([Sports plan, SPT2-05](./sports-mode.md#spt2-05-facet-tags-in-the-public-import-api)). The archive stores,
searches and browses those tags across years, and keeps a simpler ID of its own so it works fully without one:
folder and keyword parsing, typed code replacements, entry lists, cheap CLIP suggestions from vectors it already
has, and matching on the user's own confirmed photos. OCR leaves the archive (decision 16).

## Summary and recommendation

People keep asking Lifer to handle car and plane photography. This plan covers cars (spotting, motorsport,
rally, car shows), aircraft (plane spotting, airshows) and boats and ships. It also covers video, but photos
come first.

**Recommendation: one app, one library, and a Vehicles section that is off by default.** A wildlife-only
user never sees it. Someone who shoots both gets one app with one import flow, one set of drives, one search
and one Lightroom plugin. Anyone who turns on Vehicles and never imports wildlife can hide the wildlife side,
so it works as a standalone vehicle archive. We don't build a sister app. It would mean a second installer,
updater, catalog and sync story, and people who do both would have to juggle two apps.

**In the database, a vehicle photo is a capture with a domain, not a fake species.** Today every capture has
to have a species (`captures.species_id NOT NULL`, migration 002), and `captures` is already a view over
`captures_all` (migration 061). The plan:

- Add `domain` (`wildlife` or `vehicles`) to `captures_all`, and make `species_id` nullable only for vehicle
  rows.
- Redefine the `captures` view as wildlife rows only. The 75 non-test files that read `FROM`/`JOIN captures`
  then behave exactly as they do now. Life list, rarity, regions, iNaturalist and checklists never see a car.
- Move shared features (albums, trips, map, search, versions, trash, Lightroom, phone) one at a time onto a
  new all-domains view. That way nothing outside wildlife changes by accident.
- Put vehicle identity in new tables: a hierarchical subject catalog, the subjects on each capture, and
  individual vehicles such as a registration or a ship's IMO number.

**The "ID" is whatever axis the person cares about, not only make and model.** Spotters care about make and
model or the airframe. Motorsport shooters care about event, car number and driver. Car-show and commercial
shooters care about shot type. Videographers care about shot type and clip use. So Vehicles mode treats every
axis the same way: make and model, shot type, event, track or airport, car number, team, livery, operator, or
any axis the user makes up. The collection view lets the user pick one or two axes to group by and switch
them on the fly. "Collect them all" progress shows only on axes that have a known complete list, such as
every Ferrari road car or every 737 variant.

**Identification is suggest-and-confirm, and honest about accuracy.** The plan stacks these signals:

- Folder and keyword parsing, which is cheap and very accurate when the data is there.
- Tags a culling app sends: confirmed ones are tags, suggested ones are chips to confirm.
- Typed code replacements and entry lists (`=46=` to driver, team and car).
- CLIP ViT-L/14 zero-shot prompts, the model Lifer already ships.
- The user's own confirmed photos, the same approach that makes Lifer's species suggestions good.
- Later, only if the above fall short: a reference gallery of clean-licensed Wikimedia Commons photos.

Zero-shot CLIP gets roughly three in four cars right on a make/model/year benchmark, but only about one in
three aircraft variants. So the UI suggests, the user confirms, and the answer is applied to the whole burst,
folder or event at once.

**A photo gets several IDs at once, not one.** An airliner photo can carry:

- type and variant;
- operator;
- livery (standard, retro or heritage, special one-off, alliance);
- registration, typed, parsed from keywords or sent by a culling app, then looked up;
- for military aircraft, the serial and markings.

A race car gets make and model, livery or wrap, race number, team and sponsor. A ship gets vessel type, name,
operator livery and hull number. Each attribute is suggested and confirmed on its own, and each one is a
grouping axis. See [Multi-attribute identification](#multi-attribute-identification).

**The core stays on clean data only.** Lifer and Vehicles mode are free and AGPL. Data and model weights can
ship as separate downloads under their own licence, as Lifer's catalog and model packs already do. Every
dataset below is graded:

- **(a) clean:** can be bundled with anything.
- **(b) non-commercial:** only usable in an optional, separately licensed pack, and only if its terms allow
  sharing derived weights.
- **(c) unusable:** no redistribution, scraped with no licence, or derived models forbidden.

The default install uses (a) only and never depends on (b). Almost every large labelled car, aircraft and
ship dataset turns out to be (c). See [Datasets](#open-image-datasets-for-automatic-id).

**Private car licence plates are personal data.** Lifer won't OCR them. A plate is a private field the user
types in, and it never leaves the device in files, shares or sync exports unless the user asks.

## Scope test

- **Fits Lifer's goal?** Partly. Lifer is a wildlife archive. This makes it more of a DAM, which the owner
  accepts as long as it doesn't get in wildlife's way. It reuses what Lifer already does well (RAW and edit
  pairing, versions, search, maps, local AI) on a new subject.
- **Does a third party do it better?** Logbooks do logging better: SpottingLog, JetLog, PlaneSpotting, and
  Autogespot for cars. Lifer should not become a sightings log, just as it isn't one for birds today. The
  rule that only your own photo counts carries over. Photo search and photo-first organization are the gap.
  We found no tool that identifies car make and model or reads race numbers well inside a photo library
  (evidence below).
- **No disappointing features.** Lifer won't promise model year or trim from a photo. It will suggest make
  and model and say how sure it is. Year, trim, and the airframe behind a registration come from the user,
  a culling app's tags or a lookup, never a guess presented as fact.

## Evidence: how these photographers sort, name and find photos

A note on sources: Reddit, Fred Miranda, Airliners.net forum threads, the JetPhotos forums, Autogespot and the
Shipspotting help pages all refused automated fetches (403 or a paywall redirect). Where a page couldn't be
read, the points below come from search-result excerpts of those pages and are marked as such. Everything else
was read directly.

### Plane spotters

- **Registration, type and operator are the core three, with location and date attached.** One aviation
  photographer: "Each photo gets labeled using the aircraft's registration". Every photo also gets at least
  three keywords, "the shooting location, aircraft type, and operator", plus extras such as special liveries
  or night shots. Folders are "YYYY-MM-DD_Airport-Name". There's no separate log, just "a searchable Lightroom
  library". ([KN Aviation workflow](https://knaviation.net/my-aviation-photography-workflow/))
- **Folders by date and event, not by type.** "Resist the temptation to organise folders by aircraft type;
  that is what keywords and collections are for." "Dates never change, aircraft categorisations do." Shared
  keywords (event, airfield, country) go on at import, and per-aircraft keywords after the cull. "Aviation
  buyers search for registrations and display team names."
  ([Professional Aviation Photography](https://blog.professionalaviationphotography.com/editing-aviation-photos-lightroom/))
- **Keyword trees run category > manufacturer > type > subtype.** Airliners.net posters describe a tree from
  Airliner, General Aviation or Helicopter, down through manufacturer, type and subtype. They describe typing
  a registration and letting Lightroom fill in type and operator through the hierarchy, and renaming files
  with the airport's ICAO code and date. (Search excerpts of
  [How Do You Organize Your Plane Shots](https://www.airliners.net/forum/viewtopic.php?t=914709) and
  [Masterclass: Adobe Lightroom](https://www.airliners.net/forum/viewtopic.php?t=905811).)
- **A JetPhotos forum user** puts "the registration number(s) in the caption" and keywords "the type (B737,
  A321, etc), airline, and what the plane is doing". (Search excerpt,
  [JetPhotos forum](https://forums.jetphotos.com/forum/aviation-photography-videography-forums/aviation-photography-forum/1132613-logging-aircraft-or-airlines-photographed).)
- **Photo databases share one field set.** It is registration, type, operator, airport (as an ICAO code),
  date, with msn (serial) as a backup identifier. JetPhotos asks for the ICAO airport code, "Private" as the
  airline for private aircraft, and a blank registration if it's unknown. Its special scheme box is only for
  liveries that differ extensively from the standard fleet colours, so hybrids and plain white don't count.
  (Search excerpts of the [JetPhotos upload guidelines](https://www.jetphotos.com/uploadguidelines/).)
  AirHistory.net requires only the registration for most civil aircraft
  ([AirHistory upload how-to](https://airhistory.net/info/upload-howto.php)). Flickr registry groups require
  the registration "in the photo description or tags" because photos are processed automatically
  ([Flickr aircraft register group](https://www.flickr.com/groups/aircraftregister/)).
- **Collecting means airframes and registrations.** "Some spotters attempt to see every airframe and are known
  as frame spotters". Others want "every registration worn by each aircraft", or as many of a type as they
  can find ([Wikipedia: Aircraft spotting](https://en.wikipedia.org/wiki/Aircraft_spotting)). SpottingLog
  fills in airline, type and msn from a registration and shows "fleet checklists" with logged versus missing
  aircraft, for example "71% complete" ([SpottingLog features](https://spottinglog.com/features)).

### Car spotters and car-show shooters

- **Make, then model with years.** An Ultimate Car Page member makes a folder per manufacturer, then a folder
  per model "labeled with the year range and model name". Racing versions are the awkward case: do they go
  under the model or in a racing folder? (Search excerpt of
  [Ultimate Car Page forum](https://ultimatecarpage.com/forum/showthread.php?p=838773).)
- **Make, model and year as keywords, plus a pick per car.** An Adobe community user keywords every car by
  manufacturer, model and year. A Photo Forum poster adds the car's name as a keyword to their favourite shot
  of each car at a show. (Search excerpts of
  [Adobe community](https://community.adobe.com/questions-675/lightroom-keyword-database-sorting-973192) and
  [The Photo Forum](https://www.thephotoforum.com/threads/lightroom-organizing-disaster-need-suggestions.393672/page-2).)
- **Spotting sites count each car once per spotter.** Autogespot: "every unique car can only be spotted once
  per spotter", and duplicates are removed. (Search excerpt,
  [Autogespot rules](https://www.autogespot.com/all-rules-for-autogespot-listed).) So "the same car seen
  twice" matters: the car itself, not just the model, is the unit.
- **Off-the-shelf auto-tagging stops at "car".** In a Lightroom feature thread, auto-tagging "generally
  recognizes car and classic or vintage car" but fails on make and model (search excerpt,
  [Adobe ideas thread](https://community.adobe.com/feature-requests-676/p-automatic-image-tagging-664740/index3.html)).
  Excire reviews praise vehicle tagging as a category, but Excire's car-specific claim is text recognition of
  decals ([Photofocus](https://photofocus.com/reviews/excire-foto-2024-keyword-your-images-automatically/),
  [Excire Foto](https://excire.com/en/excire-foto/)).
- **Car identifier phone apps** make self-reported accuracy claims. Some warn results are often wrong for
  similar-looking models, and one user review reports a Tacoma identified as a Silverado
  ([MudCar on the App Store](https://apps.apple.com/us/app/mudcar/id1493889122)).
- **Shot types are a shared vocabulary in automotive work:** three-quarter front hero, static, detail,
  interior, rolling, panning ([Adorama car photography guide](https://www.adorama.com/alc/car-photography),
  [Adobe car photography](https://www.adobe.com/creativecloud/photography/type/car-photography)). A car shoot
  "can easily produce 1,000 or 2,000 frames"
  ([Fstoppers](https://fstoppers.com/lightroom/car-photographers-lightroom-workflow-culling-export-904799)).

### Motorsport and rally shooters

- **Car number, team, driver and co-driver are what get delivered.** A motorsport shooter "routinely need[s]
  to deliver images with tags for things like Team, Car Number, Driver, Co Driver". They want one button per
  car number ([Focus on Photography forum](https://focus-on-photography-forum.net/threads/lightroom-image-tagging-with-stream-deck.5963/)).
- **Number-keyed keyword sets.** A MotoGP photographer organizes keyword sets "by rider", so he gets "the
  rider's number right, but also his team and sponsors"
  ([photo.gp](https://photo.gp/2014/08/06/key-wording-workflow-in-adobe-lightroom/)).
- **Hand tagging takes hours, and people ask for number recognition.** A short-track shooter labelling 1,000+
  shots a night across several divisions asked Lightroom to recognise the car number and tag the driver. No
  workaround was offered
  ([Adobe community](https://community.adobe.com/questions-675/is-it-possible-could-it-be-added-in-the-future-motorsport-can-lr-recognize-feature-on-car-and-label-it-with-driver-s-name-933798)).
  Lightroom has no OCR. Sports shooters fall back on the Any Vision plugin (Google Cloud Vision) or the
  open-source [Textr](https://www.github.com/ayman/textr) plugin for bib numbers (search excerpts,
  [Adobe OCR thread](https://community.adobe.com/questions-675/ocr-and-facial-recognition-for-sports-photography-939641),
  [Lightroom Queen](https://www.lightroomqueen.com/community/threads/automatically-keyword-numbers-in-photos.45465/post-1300375)).
- **Photo Mechanic code replacement is the pro standard.** A tab-separated list maps a short code (a race
  number) to longer text such as the driver, team and car
  ([Camera Bits: code replacements](https://docs.camerabits.com/support/solutions/articles/48000223660)).
  Lifer should import that file format, not invent its own.
- **Agencies key on event and IPTC fields.** "The Headline determines the event", and full IPTC metadata
  travels with every file ([epic28](https://epic28.com/about/)).
- **Rally:** we found no rally-specific workflow write-up. The general pattern of event and stage folders with
  car-number and crew keywords is an inference from the motorsport sources above.

### Boat and ship spotters

- **The IMO number is the stable key, because names change.** A Shipspotting forum member files each ship
  under its first trading name plus IMO number (search excerpt,
  [Shipspotting forum](https://forum.shipspotting.com/index.php/topic,17380.msg94999.html)). Wikimedia Commons
  groups ship media by IMO number for the same reason, with a subcategory per name
  ([Commons: Ships by IMO number](https://download.osmand.net/wiki/Category:Ships_by_IMO_number)).
- **Upload fields:** vessel name only in the title, date and location in the description, and ship-type
  categories that exclude small leisure craft (search excerpts, [Shipspotting standards](https://www.shipspotting.com/support/9),
  [Shipspotting categories](https://www.shipspotting.com/photos/categories)). MarineTraffic autocompletes MMSI,
  IMO and type from the name
  ([MarineTraffic support](https://support.marinetraffic.com/en/articles/13641656-how-can-i-upload-a-photo)).

### Videographers

- **Clips go in bins or keywords by shot, location and date.** One guide's rule is that file names carry
  location, date and a descriptor such as b-roll
  ([Videomaker: media management](https://www.videomaker.com/article/14242-media-management)). Aviation video
  guides suggest sorting raw clips by date, location or aircraft type before editing
  ([Splice](https://spliceapp.com/blog/plane-spotting-footage-editing-workflow/)).
- **Editors already auto-tag shot type.** Final Cut Pro 11.1 adds Close Up Shot, Medium Shot and Wide Shot
  keywords by analysis and groups them into Smart Collections
  ([Final Cut Pro user guide](https://support.apple.com/guide/final-cut-pro/verb6acc101/mac)). Lifer should
  not compete with an editor. It should find the clip and hand it over.

### What each kind of shooter treats as the "ID"

| Shooter               | Primary axis                | Secondary axes                                    | Collecting?                |
| --------------------- | --------------------------- | ------------------------------------------------- | -------------------------- |
| Car spotter           | Make > model (> generation) | Location, date, the individual car                | Yes: models, rare cars     |
| Car show / commercial | Shot type, client or show   | Make > model, colour                              | Rarely                     |
| Motorsport / rally    | Event > car number          | Driver, team, session or stage, corner, shot type | No (delivery-driven)       |
| Plane spotter         | Registration (airframe)     | Type, operator, airport, livery, date             | Yes: registrations, fleets |
| Airshow / military    | Type, display team or unit  | Serial, event, shot type                          | Sometimes                  |
| Ship spotter          | Vessel (IMO, then name)     | Vessel type, operator, port, date                 | Yes: vessels, fleets       |
| Videographer          | Shot type, event            | Subject, location, clip use (b-roll, hero)        | No                         |

This table is why the primary ID has to be configurable.

## What can be identified from a photo, and what the user enters

| Level                                   | From the photo alone                | Realistic source                                                 |
| --------------------------------------- | ----------------------------------- | ---------------------------------------------------------------- |
| Vehicle kind (car, aircraft, boat)      | Yes, very reliable                  | CLIP                                                             |
| Body style, vessel type, aircraft class | Usually                             | CLIP prompts                                                     |
| Car make                                | Usually (badges, grilles)           | CLIP, reference gallery, own photos                              |
| Car model                               | Often, with confirmation            | Same, plus keywords and folders                                  |
| Car generation                          | Sometimes, if visually distinct     | Reference gallery, own photos; user confirms                     |
| Car model year, trim                    | Rarely                              | User entered                                                     |
| Aircraft manufacturer and family        | Usually                             | CLIP, reference gallery                                          |
| Aircraft variant (737-800 vs -900)      | Poorly: length and doors, not paint | Registration lookup, or user                                     |
| Operator or airline                     | Often from the livery and titles    | CLIP, registration lookup, a culling app's tags                  |
| Special livery                          | Not as a name                       | User entered (one flag plus a name), reused across the airframe  |
| Registration, IMO, race number          | Yes when legible                    | Typed, parsed or a culling app's tags, validated against formats |
| Ship name                               | Yes when legible                    | Typed, or a culling app's tags; then a lookup                    |
| Airport, track, port, corner            | No                                  | GPS plus OurAirports or saved spots; user names the corner       |
| Event, session, stage                   | No                                  | Date plus place (trip), import folder name                       |
| Driver, team                            | No                                  | Race number via a code-replacement list                          |
| Licence plate (private car)             | Yes, but we won't read it           | User entered, private                                            |

Benchmark context: CLIP ViT-L/14 zero-shot is about 77 percent on Stanford Cars (196 make/model/year classes,
cars up to 2012) and about 33 to 36 percent on FGVC-Aircraft (100 variants)
([CLIP paper, table 11](https://arxiv.org/abs/2103.00020);
[a 2026 re-evaluation reporting 76.9 and 32.5](https://arxiv.org/pdf/2606.31577)). Real spotting photos are
harder than benchmark crops: partial views, motion blur, race liveries hiding the shape. Real catalogs are
much larger than 196 classes. Expect worse than the benchmarks for zero-shot alone, and better once the
user's own confirmed photos join in, as with species.

## Design

### Where it lives

- **Settings > Vehicles: off by default.** Turning it on asks which kinds (cars, aircraft, boats) and offers a
  preset per shooter type (spotter, motorsport, car show, plane spotter, ship spotter, video). The preset only
  sets the default axes and grouping, and everything can be changed later.
- **A section switch in the sidebar (Wildlife | Vehicles)** appears only when both are in use. A vehicles-only
  user can hide Wildlife. Shared places (Library, Search, Map, Albums, Trips/Events, Trash) show both
  domains, filterable by domain.
- **The import flow is the same.** Lifer's wildlife check already sets vehicles aside: `wildlifeCheck.ts`
  lists "a car", "a bus", "a truck", "a boat" as not wildlife, and migration 216 keeps them as `not_wildlife`.
  With Vehicles on, a photo that reads as a vehicle is offered as a vehicle capture instead of being set aside.
  With Vehicles off, nothing changes.

### Data model (sketch)

- `captures_all.domain text NOT NULL DEFAULT 'wildlife' CHECK (domain IN ('wildlife','vehicles'))`, with
  `species_id` required when `domain = 'wildlife'` (a CHECK constraint, not a dropped NOT NULL for everyone).
- The view `captures` becomes wildlife only. A new view `library_captures` (all domains) is adopted by shared
  features one at a time, each with its own test.
- `subjects`: the vehicle catalog. It holds `kind` (car, aircraft, boat), `parent_id` for the hierarchy (make >
  model > generation; manufacturer > family > variant; vessel type > class), the level name, display name,
  start and end years, `wikidata_qid`, source and licence, synonyms, and `owner_user_id` for custom entries.
  This mirrors `species.kind = 'custom'` (migration 215).
- `individuals`: one real vehicle. It holds the kind, the identifier type (registration, IMO, MMSI, chassis,
  plate, nickname), the value, optional `subject_id`, and a privacy flag (plates are always private). A
  registration can move between airframes and an airframe can carry several registrations over its life, so
  an individual keeps a history of identifiers with dates.
- `capture_subjects`: what a photo shows. It holds the capture, subject, optional individual, source (folder,
  keyword, another app, model, user) and confidence. It allows several per photo (a grid start, a formation), like
  `capture_species` (migration 021).
- **Axes are tag facets.** Lifer already stores `captures_all.tags text[]` (migration 098) and smart tags use
  facet paths such as `Habitat|Wetland` (smart-tags plan, decision 2). Vehicle axes use the same form:
  `Event|Le Mans 2026`, `Shot|Panning`, `Car|46`, `Livery|Retro`, `Corner|Eau Rouge`. A user axis is
  just a new facet name. This writes straight into XMP hierarchical keywords, which Lightroom and Photo
  Mechanic users already use.
- **Shared keys with a culling app.** The tag contract fixes eight English keys: `Event`, `Team`, `Player`,
  `Number`, `Car` (a vehicle's race number), `Make`, `Model`, `Class` (race class or category, such as GT3).
  Vehicles uses those names for those axes, so tags from either app land on the same axis. A driver is a
  `Player|` (decision 17). Other axes (`Shot`, `Livery`, `Corner`, `Operator`, `Registration`) stay the
  archive's own. An incoming `Make|` or `Model|` tag also links to the matching `subjects` entry when its name
  or a synonym matches; with no match it stays a tag.

### Multi-attribute identification

Each vehicle photo has a set of attributes. Each attribute has its own suggestion, confidence and source, and
the user confirms it on its own.

| Kind     | Attributes                                                                                                                                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aircraft | Manufacturer > family > variant; operator or airline; alliance; livery (standard, retro or heritage, special, alliance) and livery name; registration (the airframe); military serial, unit and markings; airport; phase (landing, take-off...) |
| Car      | Make > model > generation; livery or wrap (name, colour); race number; team; sponsor; driver (from number); event, session or stage; corner                                                                                                     |
| Boat     | Vessel type > class; name; IMO or MMSI (the vessel); operator or company livery; hull or pennant number; port                                                                                                                                   |

**Where each one comes from, and how the attributes feed each other:**

- **Registration** (aircraft): typed, parsed from keywords or a folder name, or sent by a culling app, then a
  check against the country's prefix format (N, G-, C-, VH-...). Then a register lookup where the data is clean (see the registers table)
  fills in type, variant and serial. A confirmed registration is the strongest single signal: it fixes the
  type and usually the operator for that date. Lookups are cached, and an unknown registration stays as typed.
- **Type and variant:** CLIP, the reference gallery and the user's own photos suggest the family well. The
  variant (737-800 against -900) mostly comes from the registration or the user, because the visual
  difference is fuselage length.
- **Operator:** CLIP on the livery, the registration lookup, or typed. Operator
  names and ICAO and IATA codes come from Wikidata ([ICAO airline designator, P230](https://www.wikidata.org/wiki/Property:P230)),
  and alliances from Wikidata ([airline alliance](https://www.wikidata.org/wiki/Q465909)).
- **Livery:** there is no livery dataset. We found no open livery recognition dataset at all, and the nearest
  aircraft sets are type-only and research-licensed. So:
  - Lifer suggests the livery class from the user's own labelled photos once they exist. The first time, it
    asks.
  - A special livery is named once and attached to the airframe for a date range. Every later photo of that
    registration in that range gets it automatically. Special liveries are one-offs applied "to individual
    fleet members to highlight set occasions"
    ([Wikipedia: Aircraft livery](https://www.wikipedia.com/wiki/Cheatline)).
  - The "special" flag follows JetPhotos' rule: only liveries that differ extensively from the fleet
    standard.
  - Commons groups livery photos by colour scheme
    ([example category](https://download.osmand.net/wiki/Category:Blue,_red,_white_aircraft_liveries)), and
    Wikipedia keeps a [list of airline liveries and logos](https://www.wikipedia.org/wiki/Airline_liveries_and_logos)
    (CC BY-SA text). Both are references for naming, not training data.
- **Military serials:** user entry. We found no clean global register of military serials, so these
  are user-entered values with the individual-aircraft history.
- **Race number, team, sponsor, driver:** the number is typed as a code (`=46=`), picked from an entry list,
  or arrives as a `Car|` tag from a culling app that read it. An entry list (a Photo Mechanic code-replacement
  file or the roster CSV `number,name,team,season`, both shared with Sports) maps number to driver, team and
  car. Sponsors are typed. A car's livery or wrap is per event or season, so it attaches to the individual car
  for a date range, like aircraft liveries.
- **Ship name, hull number, IMO:** typed or parsed, then a NOAA AIS or Wikidata lookup by name or IMO. The operator comes from the lookup or the funnel livery (user labelled, as for aircraft).

**How it looks in Review and on a photo:**

- Under each photo, or each grouped burst, sits a row of attribute chips in a fixed order per kind, for
  example: `Airbus A320neo · Lufthansa · Special: "Fanhansa" · D-AINY · FRA · Landing`.
- A suggested chip shows its source (folder, keywords, lookup, model, your photos, another app) and stays
  unconfirmed until accepted. The source shows as an icon, with the reading as text, for example "From
  keywords: D-AINY".
- Keys: one key accepts every chip above the confidence bar. A chip can also be accepted, edited or rejected
  on its own, using the existing keyboard pattern for species suggestions.
- Rejecting a chip removes it for that photo only. Its siblings stay, as with `smart_tags_rejected`
  (migration 208).
- Dependent chips update together. Correcting the registration re-runs the lookup and refreshes type and
  operator unless the user already confirmed those. A chip the user confirmed is never overwritten.
- Bulk apply: a confirmed chip can be spread to the selection, the burst or the event. Registration and race
  number spread only to frames where no other source gave a different value.
- Low confidence shows as a question ("737?") at the level Lifer is sure of, never as a confident wrong
  answer.

**How attributes become axes.** Every confirmed attribute is stored either as a catalog link
(`capture_subjects`, `individuals`) or as a tag facet (`Operator|Lufthansa`, `Livery|Special|Fanhansa`,
`Car number|46`). The collection view's Group by lists every attribute the user has data for, so "operator >
registration", "livery > type" or "event > car number" work with no extra setup.

### The collection view: pivot by any axis

- A "Group by" control picks one axis, or two nested axes: make > model, event > car number, airport >
  operator, shot type > make, vessel type > vessel. It switches instantly. The last choice is remembered per
  domain, and saved groupings can be pinned (pinned filters exist already, `albums/pinnedFilters.ts`).
- Catalog axes come from the `subjects` hierarchy. Every other axis comes from tag facets. Individuals
  (registration, IMO, a named car) are an axis too, so "every photo of G-EUPT" or "this Ferrari, seen at three
  shows" is one click.
- **Collect-them-all progress shows only for axes with a known complete list.** Those are catalog levels
  backed by a curated list (every Ferrari road model, every 737 variant), or a user's own target list. Lifer
  already has these: `target_lists`/`species_lists`, migrations 195, 203 and 205. Event, shot type and
  livery never show a percentage, because there's no "all" to compare against.
- **Covers and cards reuse Lifer's.** The best photo in each group is the cover, as with species.
- Design for extremes (house rule): a busy motorsport shooter may have 300 car numbers per event over 40
  events. Groups need virtualised grids, counts, and search within the group list.

### Identification pipeline

Run at import, cheapest and surest first. Each step adds suggestions and never overwrites a user's choice.

1. **Folder and keyword parsing.** Lifer's matching already parses keywords, folders and synonyms for species.
   Add vehicle vocab: makes, models and common chassis codes as synonyms (for example "E46" for the BMW 3
   Series of that generation). Also aircraft type designators (B738), airline names and codes, ICAO and IATA
   airport codes, registrations by national prefix pattern, and ship names and IMO numbers. Import and export
   Photo Mechanic code-replacement files and the roster CSV, so `=46=` or a bare `46` maps to driver and team.
2. **Tags from a culling app,** through the public import API (Sports SPT2-05). Confirmed ones are already
   tags; suggested ones become chips. Registrations, IMO numbers and `Car|` numbers are validated the same way
   as typed ones (prefix formats, the IMO checksum, the event's entry list). Reading numbers and text off the
   photo (OCR) is the culling app's job and is not built in the archive (decision 16). No licence plate
   reading anywhere: the import API has no plate key.
3. **CLIP zero-shot.** First the vehicle kind and body style, then make and model prompts limited to the
   enabled kinds. Lifer already computes the L/14 image vector on import (`capture_embeddings`), so this only
   costs text vectors.
4. **Reference gallery matching (later, VEH-3, only if needed).** Compare the photo's vector with reference
   vectors per subject, built from
   Wikimedia Commons photos that pass `licensePolicy.ts` (cc0, cc-by, cc-by-sa, the same rule species
   reference photos follow). Commons has per-model car categories, aircraft by registration and type, and
   ships by IMO number. This is the same structure as the species reference gallery, which the owner says
   made suggestions good. Demoted 2026-12-24: fast make and model ID is the culling app's, so this is built
   only if steps 3 and 5 leave standalone users clearly short (decision 18).
5. **The user's own confirmed photos** (`userIndex.ts` pattern). Motorsport and spotting are repetitive: the
   same cars at the same tracks, the same airframes at the same airport. After a few confirmations per car,
   nearest-neighbour matching on the user's own vectors should beat everything else. This is likely the
   biggest real-world win.
6. **Context.** GPS near an OurAirports airport or a saved spot sets the place. Date plus place groups shots
   into an event (Lifer's trips). An event with a known entry list narrows the candidates.

**Review UX.** This is Lifer's existing import Review, not a new queue (a separate ID review queue was
rejected before). A burst or folder is grouped, the top suggestion is shown with its confidence, and one
keystroke confirms it for the whole group. Low-confidence levels stop at the level they're sure of: "Ferrari",
then "488 GTB?" with the generation left blank. A confirmed number or registration is reused for neighbouring
frames of the same burst.

### Shot type suggestions

The shot-type axis ships with a starting vocabulary per kind, all editable:

- **Cars:** panning, rolling, static, three-quarter front, rear, detail, interior, engine bay, banked turn,
  jump, gravel or dust (rally), wet, night or light trails, pit or garage, crash, podium.
- **Aircraft:** landing, take-off, taxi, static, cockpit, formation, vapour, night, air-to-air.
- **Boats:** underway, in port, bow-on, aerial, wake.

Signals:

- **CLIP prompts per term,** calibrated and benchmarked like smart tags (each term ships only if it clears
  the bar on held-out sessions, smart-tags decision 1). Examples: "a panning photo of a race car with a
  motion-blurred background", "a race car on a banked corner", "a close-up of a car's wheel".
- **EXIF:** a shutter speed slower than about 1/250 s with a moving subject is a panning candidate. A long
  focal length plus a sharp subject over a streaked background strengthens it. Rolling shots have a blurred
  road and a sharp car at slow shutter speeds with a short or mid focal length.
- **A blur check:** sharpness inside the vehicle box against directional blur outside it, using gradient
  direction. A panning photo has a sharp subject and horizontally smeared background. Camera makers detect
  panning from motion along one axis, the same idea
  ([US patent 5,262,820](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/5262820)). The
  vehicle box needs a detector class for cars, aircraft and boats. Lifer's bundled detector is used for
  animals and people today. Check whether its classes include vehicles before adding a model, and check any
  new model's licence.
- **Night** already comes from sun position (`gallery/sun.ts`).

### Search

"Rally car on a banked turn" and "red Ferrari 488 at Laguna Seca" are already the kind of query Lifer's search
handles: query parsing in `packages/shared` and CLIP text against photo vectors in `gallery/searchRank.ts`.
Vehicles mode adds:

- subject names and synonyms as entities (as species are);
- facet values (event, number, registration) as exact filters;
- places (track, airport, port) from GPS and saved spots;
- colour words from the existing colour pass.

Search is English-only, as for wildlife.

### Video (secondary)

Lifer already imports video as captures with poster frames (migration 096) and cover clips (217). For
vehicles:

- Sample keyframes (scene changes, plus one every few seconds) and embed each. Search matches the best frame
  and opens the clip at that time.
- Subject and shot-type suggestions vote across frames.
- Tags write to an XMP sidecar where the format allows, so Final Cut or Resolve users can bring them across.
  Lifer stays a finder, not an editor: no bins, timelines or proxies.

### What carries over, and what is hidden in Vehicles mode

| Carries over as-is or nearly                                                    | Wildlife-only, hidden for vehicles                                                     |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Import, folder import, Immich and Apple Photos sources                          | Rarity tiers and the epic tier                                                         |
| RAW and edit pairing, versions, originals, move-after-import                    | Range maps, regional checklists, sea zones, offline wildlife packs                     |
| Filing rules and library folders (new tokens: make, model, event, registration) | iNaturalist send and sync, eBird import                                                |
| Trips (shown as Events in Vehicles)                                             | Seasonality, hotspots, species descriptions                                            |
| Albums, shares, export, portfolio                                               | Sensitive-species location handling (plates have their own rule)                       |
| Search, similar photos, map, saved spots and named places                       | Captive flag questions, "new lifer" moments (unless the owner wants a vehicle version) |
| Smart tags (shared facets, plus vehicle terms)                                  |                                                                                        |
| Lightroom plugin (keywords both ways), Photo Mechanic code lists (new)          |                                                                                        |
| Phone companion (browse, search, set aside)                                     |                                                                                        |
| Stats (counts by make, airport, event)                                          |                                                                                        |
| Desktop to server sync                                                          |                                                                                        |

### Privacy: licence plates and registrations

- Plates on private cars are personal data under GDPR. The UK ICO treats number plates as personal data in
  its ANPR guidance
  ([ICO](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/cctv-and-video-surveillance/guidance-on-video-surveillance-including-cctv/additional-considerations-for-technologies-other-than-cctv/automatic-number-plate-recognition-anpr)).
  Practice varies by country: Germany habitually anonymises plates, while a Polish court held plates alone
  aren't personal data
  ([Essex repository analysis](https://repository.essex.ac.uk/19644/1/35-112-1-PB.pdf)).
- Rules for Lifer:
  - No plate reading, in the archive or through the import API.
  - A plate is a user-entered field on an individual. It is never written into image files, never in shares
    or exports, and synced only between the user's own instances.
  - "The same car seen twice" uses image similarity plus the user's confirmation, not a plate read.
- Aircraft registrations, ship names, IMO and MMSI identify vehicles, not private people, and are painted on
  in public by law, so storing them as tags is fine. Some aircraft registry records name private owners (about 59 percent of FAA
  records concern individuals, [FAA](https://www.faa.gov/licenses_certificates/aircraft_certification/aircraft_registry/about_aircraft_records)). Lifer imports only registration, type and serial from a registry,
  never owner names or addresses.

## Catalog data: sources and licences

Lifer's rule: shipped data must be commercially clean. Share-alike is fine (Lifer is AGPL). Non-commercial
or unknown terms are not.

| Data                        | Source                                                                                                                                      | Licence                                                                                                                                     | Verdict                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Car makes, models, series   | [Wikidata](https://www.wikidata.org/wiki/Wikidata:Copyright) ("automobile model" and model series items)                                    | CC0                                                                                                                                         | **Use.** Modelling is uneven, so needs a curation pass                  |
| US makes and models by year | [NHTSA vPIC](https://vpic.nhtsa.dot.gov/api/)                                                                                               | Free public US government service; formal licence page not found                                                                            | Use to fill gaps after confirming terms; US market only, no generations |
| Aircraft families, variants | Wikidata                                                                                                                                    | CC0                                                                                                                                         | **Use**                                                                 |
| Aircraft type designators   | [ICAO Doc 8643](https://www.icao.int/publications/doc-8643-aircraft-type-designators)                                                       | ICAO copyright; bulk data via ICAO API by request                                                                                           | Don't bulk copy. Keep designators as synonyms from Wikidata             |
| Airports                    | [OurAirports](https://ourairports.com/data/)                                                                                                | Public domain                                                                                                                               | **Use**                                                                 |
| Airlines                    | Wikidata (ICAO and IATA codes)                                                                                                              | CC0                                                                                                                                         | **Use**                                                                 |
| Airlines, planes, routes    | [OpenFlights](https://openflights.org/data)                                                                                                 | ODbL; some fields may come from Wikipedia                                                                                                   | Avoid: share-alike tracking for little gain over Wikidata               |
| US registrations            | [FAA releasable database](https://www.faa.gov/licenses_certificates/aircraft_certification/aircraft_registry/releasable_aircraft_download/) | US federal work; Privacy Act records with owner data                                                                                        | Use for registration, type and serial only, never owner fields          |
| UK registrations            | [CAA G-INFO download](https://www.caa.co.uk/aircraft-register/g-info/g-info-download/)                                                      | Paid; CAA database right; no copying or distribution without consent                                                                        | No. The user types in, or opens the free G-INFO web search themselves   |
| Australian registrations    | [CASA register data files](https://www.casa.gov.au/aircraft/aircraft-registration/data-files-registered-aircraft)                           | Site is CC BY 4.0 with exceptions ([CASA copyright](https://www.casa.gov.au/about-us/about-website/copyright)); not confirmed for the files | Use after confirming the files are covered                              |
| Canadian registrations      | [Transport Canada CCAR](https://tc.canada.ca/en/aviation/registering-leasing-aircraft)                                                      | Current download and licence not found                                                                                                      | Check Open Government Licence coverage before use                       |
| Other countries             | National registers vary                                                                                                                     | Check one by one                                                                                                                            | Add per country as terms allow; otherwise user entry                    |
| Military serials            | No clean global source found                                                                                                                | n/a                                                                                                                                         | User entered                                                            |
| World registration to type  | [OpenSky aircraft DB](https://traffic-viz.github.io/data_sources/aircraft.html)                                                             | Not stated for the DB; the live API is non-commercial                                                                                       | Don't ship until OpenSky confirms terms                                 |
| Vessels (US waters)         | [NOAA Marine Cadastre AIS](https://www.fisheries.noaa.gov/inport/item/77594)                                                                | CC0                                                                                                                                         | Use for name, IMO, MMSI and type                                        |
| Vessels (world)             | Wikidata ships with IMO; [ITU MARS](https://www.itu.int/en/ITU-R/terrestrial/mars/Pages/shipstationslist.aspx)                              | CC0; ITU bulk list restricted                                                                                                               | Wikidata only                                                           |
| Liveries, events, drivers   | None clean and complete                                                                                                                     | n/a                                                                                                                                         | User-defined. Code-replacement import covers entry lists                |

**Updates.** Ship the catalog as offline packs, the existing `downloaded_packs` mechanism, keyed per kind.
Refresh with one parameterised, resumable pipeline command (house rule) that pulls the Wikidata, OurAirports,
FAA and NOAA snapshots. New car models appear yearly, so the gap must be small: **user-defined entries are
required** at every level (a new model, a one-off race car, a homebuilt aircraft). They work like custom
species: owned by the user, renamable, and mergeable into a catalog entry when one appears.

## Open image datasets for automatic ID

**How licences work here.** Lifer's code is AGPL, and AGPL code can't carry a non-commercial restriction.
Data and model weights are not code, though. They can ship as a separate download under their own licence,
as Lifer's catalog and model packs already do. That gives three grades:

- **(a) Clean:** public domain, CC0, CC BY or CC BY-SA, or the user's own photos. Can be bundled with
  anything, including the default install.
- **(b) Non-commercial or research-only, and the terms allow sharing derived work.** At most an optional,
  separately licensed pack that Lifer downloads only when the user asks, with the terms shown first. The core
  must never depend on it.
- **(c) Unusable:** no redistribution, images scraped with no licence, or terms that forbid derived models or
  data. Fine for a private benchmark on the maintainer's machine. Nothing derived from it ships.

| Dataset                                                                                             | Size and classes                                                                                                                                                                                   | Coverage                 | Licence and image origin                                                                                                    | Grade                                                                                                |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Stanford Cars                                                                                       | 16,185 images, 196 make/model/year                                                                                                                                                                 | Up to 2012               | Non-commercial research ([as cited](https://arxiv.org/pdf/2204.12833)); web images; no grant to share derived weights found | (c), stale anyway                                                                                    |
| [CompCars](https://mmlab.ie.cuhk.edu.hk/datasets/comp_cars/)                                        | 136,725 web images, 163 makes, 1,716 models, year labels                                                                                                                                           | Up to about 2015         | "Non-commercial research purposes only"; no copying or distribution beyond internal use; derived data covered               | (c)                                                                                                  |
| [VMMRdb](https://github.com/faezetta/VMMRdb)                                                        | 291,752 images, 9,170 make/model/year                                                                                                                                                              | 1950 to 2016             | Repo code MIT; data licence not stated on the repo (a third-party index says CC BY 4.0); image origin not stated            | (c) until the authors confirm; would be (a) if CC BY 4.0 holds and the images were theirs to license |
| [Car-1000](https://github.com/toggle1995/Car-1000)                                                  | 140,267 images, 1,000 models, 166 makes                                                                                                                                                            | Newer than Stanford Cars | No licence stated                                                                                                           | (c)                                                                                                  |
| [DVM-CAR](https://arxiv.org/abs/2109.00881)                                                         | 1.4 million images, 899 models                                                                                                                                                                     | UK market                | CC BY-NC, which allows sharing adaptations non-commercially with credit                                                     | (b)                                                                                                  |
| [FGVC-Aircraft](https://arxiv.org/pdf/1306.5151)                                                    | 10,000 images, 100 variants, 70 families                                                                                                                                                           | Older airliners          | "Research purposes only"; Airliners.net photographers keep copyright                                                        | (c)                                                                                                  |
| MARVEL ([paper](https://ipsjcva.springeropen.com/articles/10.1186/s41074-017-0033-4))               | About 2 million images, vessel type categories, IMO identity                                                                                                                                       | To about 2017            | Downloaded from Shipspotting, user-uploaded; no licence found                                                               | (c)                                                                                                  |
| [VESSA](https://zenodo.org/records/17246832)                                                        | 200,000+ vessel images                                                                                                                                                                             | Recent                   | Mainly Shipspotting, per-image copyright listed                                                                             | (c) as a whole; check the per-image list for any CC files                                            |
| Singapore Maritime Dataset                                                                          | 20,367 video frames, vessel detection ([via SeaSAW paper](https://openaccess.thecvf.com/content/CVPR2022W/Precognition/papers/Kaur_Sea_Situational_Awareness_SeaSAW_Dataset_CVPRW_2022_paper.pdf)) | Singapore waters         | No licence found; detection, not identity                                                                                   | (c), and off-target                                                                                  |
| ShipsNet                                                                                            | Satellite image chips                                                                                                                                                                              | n/a                      | Not relevant to ground photos                                                                                               | n/a                                                                                                  |
| Livery datasets                                                                                     | None found ([search](https://huggingface.co/datasets/Voxel51/FGVC-Aircraft) turned up type-only sets)                                                                                              | n/a                      | n/a                                                                                                                         | n/a: user-labelled                                                                                   |
| [NVIDIA VehicleMakeNet](https://catalog.ngc.nvidia.com/orgs/nvidia/teams/tao/models/vehiclemakenet) | 20 car brands                                                                                                                                                                                      | Unknown                  | NVIDIA model licence, proprietary data                                                                                      | (c) for Lifer: too coarse, terms not AGPL-friendly                                                   |
| [HF car_brand_image_detection](https://huggingface.co/dima806/car_brand_image_detection)            | Brands                                                                                                                                                                                             | Unknown                  | Card says Apache-2.0; training data unknown                                                                                 | (c): provenance unknown                                                                              |
| [HF spotr_model](https://huggingface.co/colindamon/spotr_model)                                     | Stanford Cars classes                                                                                                                                                                              | Up to 2012               | GPL-3.0 weights trained on non-commercial data                                                                              | (c)                                                                                                  |
| **Wikimedia Commons**                                                                               | Per-model car categories, aircraft by registration and type, ships by IMO, livery colour schemes                                                                                                   | Current, growing         | Per-file licence: filter to cc0, cc-by, cc-by-sa with credit (`licensePolicy.ts`)                                           | **(a)**                                                                                              |
| **The user's own photos**                                                                           | Whatever they shoot                                                                                                                                                                                | Always current           | Theirs, stays local                                                                                                         | **(a)**                                                                                              |

**Recommended path: clean only.** The default install and every pack Lifer offers by default use (a) data
only:

- the CLIP model Lifer already ships, for zero-shot;
- reference vectors from licence-filtered Commons photos, the species pattern;
- nearest-neighbour matching on the user's own confirmed photos;
- clean catalog lookups for typed, parsed or received registrations, numbers and names.

No fine-tuning for now. There's no clean large training set, and the user's own photos close most of the gap
for the cars and aircraft they actually shoot. Keep the model swappable, as with Preen's BioCLIP choice.
Video reuses the photo pipeline on sampled keyframes.

**The (b) option, and its risk.** DVM-CAR is the only (b) candidate we found. An optional "extra car
accuracy" pack could carry reference vectors or a small classifier head derived from it, downloaded on
request with its CC BY-NC terms shown. Risks:

- it binds whoever downloads it to non-commercial use, which forks and business users may not notice;
- it is UK-market only and from 2021 at the latest;
- it would have to be kept out of Preen, the paid product, entirely;
- whether weights count as an adaptation under CC is unsettled.

Recommend not building it unless VEH-2's measurements show the clean path falling clearly short on cars.
(c) datasets are used only for a private, local benchmark, and nothing derived from them leaves the
machine.

## Phases

Each phase delivers something useful on its own. Effort figures are omitted on purpose: they depend on review
and labelling time, which doesn't compress.

**VEH-1: Find my vehicle photos fast** (the core ask)

- Settings switch, kinds and shooter presets. Domain column, wildlife-only `captures` view, `library_captures`
  adopted by import, library, versions, search, map, albums, trips (as Events) and trash.
- The vehicle check routes photos to Vehicles instead of "not wildlife" when the switch is on.
- Catalog pack v1: makes, models and series (Wikidata, curated), aircraft manufacturers, families and
  variants, airlines, airports (OurAirports), vessel types. User-defined entries at every level.
- Folder and keyword parsing, Photo Mechanic code-replacement and roster CSV import and export (shared with
  Sports SPT2-03), typed `=46=` codes, CLIP zero-shot make/model and kind suggestions in Review, and bulk-apply
  to a burst, folder or event.
- Facet tags from a culling app through the public import API (Sports SPT2-05, built once for both), shown as
  confirmed tags or suggestion chips on the shared keys.
- The multi-attribute chip row in Review and on the photo: type, operator, livery, registration, number,
  team, vessel name, typed or parsed, each confirmed on its own.
- Tag-facet axes (event, number, corner, livery, user axes) and the pivot collection view with two-level
  grouping. No progress bars yet.
- Search entities for subjects and facets. Video: import, search on poster frames.
- Lightroom keywords both ways for the new facets.

**VEH-2: Better IDs**

- Registration lookups (FAA N-numbers first, then other registers as their terms are confirmed) fill type,
  variant and serial into dependent chips, from typed, parsed or received registrations.
- Operator suggestions from CLIP and lookup. Livery suggestions from the user's own labelled photos. Special
  liveries attach to an airframe or car for a date range.
- Matching on the user's own photos.
- Individuals (registration, IMO, named car) with identifier history, and "seen before" suggestions.
- Shot-type suggestions (CLIP plus EXIF plus blur check), benchmarked per term.
- Video keyframe sampling, frame-level search hits and voting.

**VEH-3: Collecting**

- Progress on complete-list axes (catalog levels, user target lists), covers, stats.
- Fleet checklists from operator plus type where clean register data exists (FAA; CASA if confirmed).
  Airport, track and port pages built on saved spots.
- Only if VEH-2 measurements leave standalone users clearly short (decision 18): the Commons reference
  gallery per subject (licence-filtered).
- Only if VEH-2 measurements call for it, and after decision 13: the optional (b) car accuracy pack.

**VEH-4: Everywhere**

- Phone companion parity (browse by axis, search), sync of vehicle data, and Smart tags vehicle vocabulary
  written into files.

## Open decisions (each with a recommendation)

1. **One app or a sister app?** Recommend one app with an off-by-default Vehicles section. Wildlife can be
   hidden for vehicle-only users.
2. **How vehicle photos sit in the database.** Recommend a `domain` column with a wildlife-only `captures`
   view. The alternative is vehicles as `species` rows with a new kind. That is faster to start, but rarity,
   regions, iNaturalist and life-list code (113 API files touch `species_id`) would each need a guard, and a
   missed guard leaks cars into wildlife.
3. **The default library folder layout for vehicles.** Recommend date and event first
   (`Vehicles/<year>/<date> <event>/`), because the research shows folders by date and event with
   identity in keywords. Make/model or registration layouts are available as filing rules.
4. **The primary ID per user.** Recommend presets chosen at switch-on (spotter, motorsport, car show, plane
   spotter, ship spotter, video), each setting the default group-by axes, editable any time.
5. **Licence plates.** Recommend no plate OCR at all. Plates are a private, user-entered field, kept out of
   files, shares and exports. Optional blur-on-share can come later if asked for.
6. **Liveries, events, drivers.** Recommend user-defined values only, with a JetPhotos-style "special livery"
   flag. Driver and team come from code-replacement lists or the roster CSV, or from a culling app's tags.
7. **Which complete lists count for collecting.** Recommend only curated catalog levels shipped in packs (for
   example a make's road models), plus the user's own target lists. Never show percentages on open-ended
   axes.
8. **Data sources.** Recommend Wikidata, OurAirports, the FAA (no owner fields) and NOAA AIS. Skip OpenFlights
   (ODbL bookkeeping), ICAO Doc 8643 bulk data and OpenSky until their terms are confirmed.
9. **Model training.** Recommend no shipped fine-tuned weights. Use zero-shot plus Commons reference vectors
   plus the user's own photos. Research datasets are for local benchmarking only.
10. **Boats in VEH-1 or later?** Recommend catalog-light boats in VEH-1 (vessel types, user names, IMO as an
    individual), with full vessel data in VEH-3. The demand evidence is weaker than for cars and aircraft.
11. **How deep video goes.** Recommend finding and tagging only (keyframe search, tags to sidecars), with no
    editing features.
12. **Collection moments.** Should a first registration, model or vessel get a "new lifer" style moment?
    Recommend yes for catalog-backed axes only, as a later VEH-3 item, off for motorsport presets.
13. **An optional non-commercial (grade b) accuracy pack?** Recommend no for now. The clean path is the
    default and the core never depends on (b). Revisit a DVM-CAR-derived pack, shown with its CC BY-NC terms
    and kept out of Preen, only if VEH-2 benchmarks show clean matching falling clearly short on cars.
14. **Register lookups beyond the FAA.** Recommend adding countries only where the licence is confirmed
    (CASA next, Canada after a check). The UK's G-INFO download is paid and forbids redistribution, so for
    G- registrations Lifer offers a link to the free G-INFO web search instead of a lookup.
15. **The attribute set per kind.** Recommend the fixed chip order in the multi-attribute table as the
    default, with user axes added at the end and the whole row reorderable per preset.

Decided 2026-12-24 (owner, with the culling app's session):

16. **OCR in the archive?** Changed: no. Race numbers, registrations, titles and ship names read off the photo
    are the culling app's job, sent as tags. The archive keeps typed entry, parsing, entry lists and lookups,
    and ships no OCR model. This replaces OCR in VEH-1 and VEH-2 and drops the PaddleOCR licence check.
17. **Drivers on the shared keys.** Settled 2026-12-24 with the culling app's session: use `Player|` for a driver, beside `Car|`, `Team|` and `Class|`, so one
    roster file and one tag contract serve Sports and motorsport. The contract keeps its eight keys.
18. **Commons reference gallery.** Changed: demoted from VEH-2 to an optional VEH-3 item, built only if CLIP
    zero-shot plus the user's own photos leave standalone users clearly short. Fast make and model ID is the
    culling app's.
