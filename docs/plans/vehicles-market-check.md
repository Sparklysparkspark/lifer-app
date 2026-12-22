# Vehicle photo tools: market check

Status: research note for [Vehicles mode](./vehicles-mode.md). Written 2026-12-22. No app code.

## Summary

- **Nobody does the whole job.** Vehicle photographers sort and deliver with general tools (Photo Mechanic,
  Lightroom Classic) and type the IDs by hand. Spotting logbooks (SpottingLog, JetLog, PlaneSpotting) look up a
  registration you type, but don't read your photos. Event sales platforms (WaldoPro, RunSignup, Sportpxl)
  read bib and plate numbers, but only inside their own cloud stores for selling photos.
- **Two things changed in 2026.** Camera Bits shelved Photo Mechanic Plus, its catalog edition, in February
  2026, so Photo Mechanic users have no catalog from the same vendor any more. And Excire Foto 2027 (June 2026)
  added local text recognition that makes race numbers and decals searchable. So "search for a number" is no
  longer unique to Lifer. Turning a number into a driver, team or airframe, and into keywords other apps read,
  still is.
- **Make and model from a photo is still weak everywhere.** General AI tagging says "car". Phone identifier
  apps work one photo at a time and warn they are often wrong on similar models. A hobby tool (Tagomatic) that
  tags make, model and race number locally exists, but early users report it as slow, JPEG-only and hit or
  miss.
- **Lifer is a DAM, but not a Photo Mechanic.** Photo Mechanic is the fastest way to get photos off a card,
  pick the keepers and caption them. Lifer is the archive afterwards: many drives, search, AI identification
  and collections. Photo Mechanic is far stronger at ingest, culling speed, captioning and delivery.
- **Most valuable Vehicles-mode features, in order:** reading race numbers and registrations and filling in
  the rest from an entry list or registry; importing Photo Mechanic code-replacement files; applying an ID to a
  whole burst at once; writing it all as standard keywords; then make/model suggestions, pivoting, and
  collection progress. Video comes last.

A note on sources: Reddit, Airliners.net, Fred Miranda and Autogespot refuse automated fetches. Where a page
couldn't be read, the point comes from a search excerpt and is marked "(excerpt)". Everything else was read
directly. App Store and vendor pages are the vendor's own claims, not tests.

## 1. What vehicle photographers use today

### General ingest, cull and caption tools

- **Photo Mechanic** is "a front-end photo ingesting, tagging, and browsing tool". It handles "the initial
  capture of photos from the camera, previewing and making selections, and tagging each photo", and is "meant
  to be used in concert with a dedicated photo editing program". It "does not include photo cataloging or asset
  management features" ([Wikipedia](https://en.wikipedia.org/wiki/Photo_Mechanic)). A reviewer: "Instantly
  (literally instantly), all the thumbnails will display", and "PMP is not an editor" beyond rotate, resize and
  crop ([Fstoppers](https://fstoppers.com/originals/photo-mechanic-plus-lightroom-killer-depth-fstoppers-review-part-1-importing-525089)).
- **Code replacement is its signature feature for sport.** A tab-separated text file maps a short code to
  longer text. The vendor's own example is a sports roster where `CC2` expands to a player's full name, so
  "you only need to remember the correct spelling once"
  ([Camera Bits: code replacements](https://docs.camerabits.com/support/solutions/articles/48000223660)).
  Photo Mechanic 6 added Hot Codes, which pick a replacement from other metadata in the file
  ([Camera Bits: Hot Codes](https://docs.camerabits.com/support/solutions/articles/48001252633-hot-codes)).
  As long ago as 2010, the answer to "bib number recognition software?" was "a numeric keypad with code
  replacement in Photomechanic" (excerpt, [Fred Miranda](https://www.fredmiranda.com/forum/topic/931027/0)).
- **Photo Mechanic Plus is gone.** "We've made the difficult decision to shelve Photo Mechanic Plus, and it
  will no longer be available for purchase." The catalog "relies on a 3rd-party technology that is now
  unsupported". The standard edition "is completely unaffected" (27 February 2026,
  [Camera Bits](https://home.camerabits.com/photo-mechanic-plus-is-no-longer-available-for-purchase/)).
  Standard costs $14.99 a month, $149 a year or $299 perpetual
  ([Camera Bits pricing](https://docs.camerabits.com/support/solutions/articles/48001252734-photo-mechanic-pricing-and-information)).
- **Lightroom Classic** is the default archive in the forum workflows the [Vehicles plan](./vehicles-mode.md)
  collected: keyword trees by category, manufacturer and type, with registrations typed in by hand. Its
  auto-tagging "generally recognizes car and classic or vintage car" but not make or model (excerpt,
  [Adobe ideas thread](https://community.adobe.com/feature-requests-676/p-automatic-image-tagging-664740/index3.html)).
  Its AI search is in cloud Lightroom only, not Classic (excerpt,
  [Adobe community](https://community.adobe.com/questions-675/ai-assisted-search-for-lrc-so-it-catches-up-to-the-competition-970546)).
  A short-track shooter tagging 1,000+ shots a night asked for number recognition and got no workaround
  ([Adobe community](https://community.adobe.com/questions-675/is-it-possible-could-it-be-added-in-the-future-motorsport-can-lr-recognize-feature-on-car-and-label-it-with-driver-s-name-933798)).
  Smart Previews let you edit while the original is offline, and the Library Filter can filter by keyword,
  camera and other metadata ([Adobe help](https://helpx.adobe.com/lightroom-classic/desktop/organize-photos-in-lightroom-classic/metadata-filters-in-lightroom-classic.html)).
  Subscription only; the cheapest plan went from $9.99 to $11.99 a month for new monthly customers in January
  2025 ([PetaPixel](https://petapixel.com/2024/12/18/adobe-is-ditching-their-cheapest-photography-plan-for-new-customers-now-what)).
- **Capture One** has "not historically included AI keywording"; its 2025 AI work was masking and retouching
  (excerpt, [PetaPixel](https://petapixel.com/2025/12/11/acdsee-photo-studio-for-mac-26-takes-aim-at-lightroom-and-capture-one-with-faster-smarter-fully-local-ai)).
  Pro is about $18 a month, with a perpetual licence still offered
  ([Newsshooter](https://www.newsshooter.com/2026/06/01/capture-one-raises-prices-again-is-it-still-worth-it-or-time-to-jump-ship/),
  [Capture One pricing](https://captureone.com/pricing)).

### AI search and tagging tools

- **Excire Foto 2027** (launched 16 June 2026) reads visible text, from "an athlete's bib number" to "a vehicle
  decal", and makes it searchable. "Everything runs on your machine." One-time $249, Windows and macOS. No make
  or model recognition is mentioned
  ([PhotoWorkout](https://www.photoworkout.com/excire-foto-2027-launch/)). You can't train it on your own
  subjects: "Unfortunately, this isn't possible" ([Excire Foto](https://excire.com/en/excire-foto/)). Excire
  Search brings the same AI into Lightroom Classic as a plugin.
- **Any Vision** (Lightroom Classic plugin) sends photos to Google Cloud Vision and Gemini. Its OCR "isn't
  perfect but a number of sports-event photographers find it useful for extracting bib and jersey numbers"
  (excerpt, [John R. Ellis](https://johnrellis.com/lightroom/anyvision.htm)). One motorsport user says it cost
  about £20 for 40,000 to 50,000 images, but uploading 4,000 to 5,000 photos takes hours
  ([TalkPhotography](https://www.talkphotography.co.uk/threads/automatic-tagging-of-cars-and-bikes.771092/)).
- **Textr** is an open-source Lightroom plugin for bib numbers ([GitHub](https://www.github.com/ayman/textr)).
- **AI Image Tagger** (Lightroom Classic plugin) asks Gemini, OpenAI or a local Ollama model for keywords and
  captions ([docs](https://obelix74.github.io/lr-ai-image-tagger-docs)). It could be prompted for make and
  model; we found no test of how well that works.
- **Tagomatic** (free, Windows, late 2025) runs a local vision model through Ollama to tag make, model and race
  number, and can read a race results PDF to add driver names. Its main user estimates "about 90%" accuracy,
  about 20 seconds per image on a fast GPU, JPEG only, with stylised numbers misread and only the nearest
  vehicle tagged. Another user couldn't get it to work and uninstalled it. The same thread recommends
  **Racetagger**, a pay-per-use cloud service at 1 to 2 seconds per photo, and objects to its cost at 4,000 to
  5,000 photos per event ([TalkPhotography](https://www.talkphotography.co.uk/threads/automatic-tagging-of-cars-and-bikes.771092/)).
- **Peakto** (Mac) catalogs folders, NAS drives and Lightroom, Capture One and Apple Photos libraries with
  local AI search, including content on disconnected drives (excerpts,
  [App Store](https://apps.apple.com/app/id1633496874),
  [Fstoppers](https://fstoppers.com/lightroom/peakto-search-lightroom-plugin-which-instantly-finds-any-photo-or-video-have-661805)).
  About $270 one-time or $9 to $15 a month in 2025 (excerpt,
  [PetaPixel](https://petapixel.com/2025/03/18/ai-powered-peakto-app-lets-you-find-the-perfect-image-from-anywhere)).
- **digiKam** has a Tesseract OCR tool that can save found text into the image's XMP
  ([digiKam docs](https://docs.digikam.org/en/post_processing/ocrtext_converter.html)). Its auto-tagging uses
  general object models, and a 2024 bug report called its accuracy "very bad" before newer models landed
  ([KDE bug 495540](https://bugs.kde.org/show_bug.cgi?id=495540)).
- **ON1 Photo RAW** has AI keywording in its Browse module and says most AI runs locally (excerpts,
  [ON1 Photo Keyword AI](https://www.on1.com/products/photo-keyword-ai),
  [Unite.AI](https://www.unite.ai/on1-brings-photo-raw-2027-to-mac-and-windows-with-local-ai-tools/)).
- **Mylio Photos** recognises "over 1,000 activities, objects, and properties" on device; a user indexes about
  12 TB on a NAS (excerpts, [App Store](https://apps.apple.com/us/app/id908787435)).
- **Eagle** is a designer's asset library with local AI tagging and search
  ([Eagle blog](https://eagle.cool/blog/post/eagle-plugin-ai-search)); about $35 one-time (excerpt,
  [Capterra](https://www.capterra.com/p/184384/Eagle/reviews/1831706/)).

### Phone and self-hosted libraries

- **Google Photos** Ask Photos (Gemini) can find "your" car and read its plate as text; we found no source
  showing it names make or model (excerpts,
  [9to5Google](https://9to5google.com/2024/05/14/google-photos-ask-photos-will-let-you-search-your-images-with-voice-prompts/),
  [Google help](https://support.google.com/photos/answer/15318661)).
- **Apple Photos** can search text in photos through system search, and Live Text reads it
  ([9to5Mac](https://9to5mac.com/2022/04/15/search-your-photos-by-text-iphone/),
  [Apple](https://support.apple.com/guide/iphone/interact-photos-live-text-visual-iph37fdd714b/15.0/ios)). Only a
  third-party glossary claims Visual Look Up names car models; Apple doesn't document it (excerpt,
  [glossary](https://ios-apps-website.web.app/glossary/visual-lookup)).
- **Immich** added OCR search in v2.2 (October 2025) beside its CLIP smart search
  ([Immich v2.2](https://immich.app/blog/v2.2.0-release)). It doesn't group RAW+JPEG pairs on its own (excerpt,
  [SSD Nodes](https://www.ssdnodes.com/learn/lang/ja/immich-raw-photos-and-raw-jpeg-pairs)), and read-only
  external libraries can't take XMP sidecars ([Immich docs](https://docs.immich.app/features/libraries/)).
- **PhotoPrism** labels broad categories and can call Ollama or OpenAI for captions and labels; we found no OCR
  or vehicle labels (excerpts, [PhotoPrism Plus](https://www.photoprism.app/plus/),
  [MakerStack](https://makerstack.co/reviews/photoprism-review/)).

### Vehicle-specific apps

- **SpottingLog** (web app) fills in airline, type, MSN and status when you type a registration, shows fleet
  checklists, and stores attached photos at 1024x683. Nothing reads a registration from a photo
  ([SpottingLog features](https://spottinglog.com/features)).
- **JetLog** (Android) is a logbook beside Flightradar24 and others: date, callsign, photos, airline completion
  progress, CSV and Excel export (excerpt,
  [Google Play](https://play.google.com/store/apps/details?id=uk.jetlog.app)).
- **PlaneSpotting** (iOS) looks up typed registrations; a premium UK registration database is £4.99 a year
  ([App Store](https://apps.apple.com/us/app/id1367589571)).
- **Tail ID** (iPhone, free) uses "AI vision (not just text recognition)" to read tail numbers, one in-app
  photo at a time, uploaded for processing ([App Store](https://apps.apple.com/app/id6776090275)). Many other
  "plane identifier" apps exist with similar claims (excerpt,
  [App Store search](https://apps.apple.com/us/app/-/id6736696480)).
- **Autogespot** is a car-spotting site where "every unique car can only be spotted once per spotter" (excerpt,
  [Autogespot rules](https://www.autogespot.com/all-rules-for-autogespot-listed)); since March 2025 it bans
  AI-generated photos (excerpt, [Autogespot site rules](https://www.autogespot.com/siterules)).
- **Car identifier apps** are numerous. One warns matches "can be incomplete or wrong, especially for visually
  similar models, modified vehicles, or unclear photos" (excerpt,
  [Car Identifier - Snap & Scan](https://apps.apple.com/app/id6737360366)); a MudCar review reports a Tacoma
  identified as a Silverado ([MudCar](https://apps.apple.com/us/app/mudcar/id1493889122)). We found no app
  called **CarNet** in the stores; only a hackathon project of that name (excerpt,
  [Devpost](https://devpost.com/software/carnet)).

### Race and bib number services

- **WaldoPro** (March 2026) reads runner bibs and motocross plates, then sells and delivers photos to athletes
  through its web app ([Dead Pixels Society](https://thedeadpixelssociety.com/waldopro-introduces-ai-bib-race-number-recognition-for-running-cycling-and-motocross-photography/)).
- **Pic2Go** uses a 2D barcode printed on each bib, paid for by the race organiser (excerpt,
  [Race Directors HQ](https://www.racedirectorshq.com/race-photo-sharing-pic2go)).
- **RunSignup, Race Roster, MYLAPS RunnerTag, Sportpxl, FotoOwl** auto-tag bibs (some add face matching) to
  sell or hand out event photos (excerpts, [RunSignup](https://info.runsignup.com/raceday-photos),
  [Race Roster](https://raceroster.com/articles/simplified-photo-tagging-with-facial-recognition),
  [Sportpxl](https://sportpxl.com/en/trail-triathlon-running-events/),
  [FotoOwl](https://fotoowl.ai/blogs/how-to-deliver-race-photos-to-runners-by-bib-number)). Sportpxl reads
  "bib numbers, plates, stickers". We found no product called **RaceID** or **FotoMatch**.
- **Constructor Race Lens** is for teams, not photographers: up to 100,000 images per event, filtered by team,
  car number or track sector (excerpt, [Constructor](https://constructor.tech/ru/node/63)). Its research paper
  reports about 98.6% number accuracy on NASCAR and F1 images (excerpt,
  [arXiv 2310.13515](https://arxiv.org/pdf/2310.13515)).

## 2. Feature comparison

"Unknown" means we didn't find a source, not that the feature is missing. "Code repl." is Photo Mechanic-style
code replacement.

| Tool                     | Make/model ID                    | Reads race numbers or registrations | Keyword hierarchy / code repl.   | Group or pivot by any field     | RAW+JPEG and edits together | Offline drives / NAS           | Local or cloud       | Video             | Price / licence                              |
| ------------------------ | -------------------------------- | ----------------------------------- | -------------------------------- | ------------------------------- | --------------------------- | ------------------------------ | -------------------- | ----------------- | -------------------------------------------- |
| Photo Mechanic           | No                               | No (typed via code repl.)           | Unknown / Yes                    | No (browser, not catalog)       | Unknown                     | No (Plus catalog discontinued) | Local                | Unknown           | $14.99/mo, $149/yr or $299; closed; Mac, Win |
| Lightroom Classic        | No ("car" only)                  | No (plugins only)                   | Yes / Unknown                    | Partly (Library Filter columns) | Unknown                     | Yes (Smart Previews)           | Local                | Unknown           | Subscription; closed                         |
| Lightroom (cloud)        | No evidence                      | Unknown                             | Unknown                          | Unknown                         | Unknown                     | No (cloud library)             | Cloud                | Unknown           | Subscription; closed                         |
| Capture One              | No                               | No                                  | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Local                | Unknown           | ~$18/mo or perpetual; closed                 |
| Excire Foto 2027         | No                               | Yes, as searchable text             | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Local                | Listed, no detail | $249 one-time; closed; Mac, Win              |
| Any Vision (Lr plugin)   | Unknown (prompt-based)           | Yes, OCR via Google                 | Via Lightroom                    | Via Lightroom                   | Via Lightroom               | Via Lightroom                  | Cloud (Google)       | Unknown           | Licence + Google API fees                    |
| Tagomatic                | Yes, reported ~90%               | Race numbers, yes                   | Unknown                          | Unknown                         | No (JPEG only)              | Unknown                        | Local (Ollama)       | Unknown           | Free; Windows; beta                          |
| Racetagger               | Unknown                          | Race numbers, yes                   | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Cloud                | Unknown           | Pay per use                                  |
| Peakto                   | Unknown                          | Unknown                             | Unknown                          | Unknown                         | Unknown                     | Yes, incl. disconnected drives | Local                | Yes (3.0)         | ~$270 or subscription; Mac                   |
| digiKam                  | No (general objects)             | OCR tool, saves text to XMP         | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Local                | Unknown           | Free, open source                            |
| ON1 Photo RAW            | Unknown                          | Unknown                             | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Mostly local         | Unknown           | Paid; closed                                 |
| Mylio Photos             | No evidence                      | Unknown                             | Unknown                          | Unknown                         | Unknown                     | NAS indexing reported          | Local                | Unknown           | Prices conflict; closed                      |
| Eagle                    | No evidence                      | Unknown                             | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Local                | Unknown           | ~$35 one-time; closed                        |
| Apple Photos             | Unconfirmed                      | Text search, yes                    | No evidence                      | No evidence                     | Unknown                     | No evidence                    | Device + iCloud      | Yes               | Free with device                             |
| Google Photos            | Not confirmed                    | Reads plates as text                | No evidence                      | No evidence                     | Unknown                     | No (cloud)                     | Cloud                | Yes               | Free tier + storage                          |
| Immich                   | No (CLIP search only)            | OCR search since v2.2               | Unknown                          | Unknown                         | No auto pairing             | Yes, external libraries        | Self-hosted          | Yes               | Free, open source                            |
| PhotoPrism               | No evidence                      | No evidence                         | Unknown                          | Unknown                         | Unknown                     | Unknown                        | Self-hosted          | Unknown           | Free + Plus from €2/mo                       |
| SpottingLog              | No                               | Typed lookup only                   | No                               | Fleet checklists                | No (1024x683 copies)        | No                             | Cloud (web app)      | No evidence       | Paid after 7-day trial                       |
| JetLog                   | No                               | Unknown                             | No                               | Airline progress                | No                          | No                             | Phone                | No evidence       | Free + in-app purchases                      |
| PlaneSpotting            | No                               | Typed lookup only                   | No                               | Unknown                         | No                          | No                             | Phone                | No evidence       | Free; £4.99/yr database                      |
| Tail ID                  | Profile, via tail number         | Tail numbers, one photo at a time   | No                               | No                              | No                          | No                             | Cloud upload         | No                | Free                                         |
| Car identifier apps      | Yes, often wrong on similar cars | No                                  | No                               | No                              | No                          | No                             | Mostly cloud         | No                | Often subscription                           |
| WaldoPro, Sportpxl, etc. | No                               | Bibs and plates, yes                | No                               | By number                       | Unknown                     | No                             | Cloud                | Unknown           | Commission or fee                            |
| **Lifer today**          | No (wildlife species only)       | No                                  | Writes hierarchical keyword / No | Species, place, date, trip axes | Yes (RAW and edit paired)   | Yes, with offline thumbnails   | Local or self-hosted | Yes               | Free, AGPL                                   |

Lifer's row comes from its own guides: [library folders](../docs/guides/library-folders.md),
[metadata](../docs/guides/metadata-and-file-names.md), [gallery and search](../docs/guides/gallery-and-search.md)
and [culling with other apps](../docs/guides/culling-with-other-apps.md).

## 3. Is Lifer a DAM like Photo Mechanic?

**What a DAM is.** Digital asset management is software that "helps owners manage collections of digital
files": ingest, cataloging with metadata, "a searchable index that supports retrieval of assets by their content
and metadata", distribution and access rights ([Wikipedia](https://en.wikipedia.org/wiki/Digital_asset_management)).

**What Photo Mechanic is.** Strictly, standard Photo Mechanic is not a DAM. It is the step before one: copy
photos off the card, see them instantly, pick keepers, and stamp captions and keywords on them at speed. It
"does not include photo cataloging or asset management features"
([Wikipedia](https://en.wikipedia.org/wiki/Photo_Mechanic)). Photo Mechanic Plus added a catalog, and that
edition is now discontinued ([Camera Bits](https://home.camerabits.com/photo-mechanic-plus-is-no-longer-available-for-purchase/)).

**What Lifer is.** Lifer is a DAM for one subject: the archive after the cull, organised around what is in the
photo. So Lifer and Photo Mechanic sit at opposite ends of the same pipeline, and Lifer's culling guide already
tells people to cull in Photo Mechanic first ([culling with other apps](../docs/guides/culling-with-other-apps.md)).

| Area                       | Photo Mechanic                                                                    | Lifer                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Ingest speed               | **Far stronger.** Instant thumbnails, rename and caption during ingest from cards | Imports folders, trips and libraries; no card ingest workflow in the guides                           |
| Culling                    | **Far stronger.** Built for picking keepers fast                                  | Doesn't cull; reads Photo Mechanic, Lightroom and other apps' picks and rejects at import             |
| IPTC/XMP metadata          | **Far stronger.** Full IPTC template, variables                                   | Writes creator, copyright, title, caption, keywords and a hierarchical species keyword from templates |
| Code replacement           | **Yes**, the industry standard, plus Hot Codes                                    | No                                                                                                    |
| Catalog of many drives     | Not in standard; Plus catalog discontinued                                        | **Yes.** Drives and NAS shares, browsable with thumbnails while unplugged                             |
| Search                     | Within the folders you browse                                                     | **Stronger.** Natural-language search over the whole archive: subject, place, date, "looks like"      |
| AI identification          | None found                                                                        | **Yes**, local species suggestions trained on your own photos                                         |
| Collections and life lists | No                                                                                | **Yes.** Life lists, regional checklists, albums, smart albums, trips                                 |
| Editing integration        | Hands photos to your editor                                                       | Opens photos in your editor; Lightroom Classic plugin; pairs RAW with edited copies                   |
| Sharing and delivery       | **Far stronger** for agencies and clients (captioned files out fast)              | Album export and share links on a server; not built for deadline delivery                             |
| Price and licence          | $14.99/mo, $149/yr or $299; closed source; Mac and Windows                        | Free, AGPL; macOS, Windows, Linux, self-hosted server, phone companion                                |

**Where Photo Mechanic is far stronger, honestly:** getting thousands of frames off cards and culled in
minutes, captioning to agency standards with code replacements, and sending finished files to an editor on
deadline. Pros under deadline will keep it. Lifer should not try to replace it. It should take Photo
Mechanic's output (picks, captions, code files) and be the archive Photo Mechanic no longer offers.

## 4. The real gap, and which features matter most

**The gap.** Identifying vehicles is typed by hand into general tools. The tools that read numbers are either
cloud stores built to sell event photos, cloud plugins that cost hours of uploading, or new and unreliable
hobby software. Spotting logbooks know every registration but never look at your photos. Since February 2026,
Photo Mechanic users also have no first-party catalog.

Ranked by evidence of pain and by what nobody else does well:

1. **Read race numbers and registrations, then fill in the rest from a list.** A shooter at 1,000+ frames a
   night asked Lightroom for exactly this and got nothing
   ([Adobe community](https://community.adobe.com/questions-675/is-it-possible-could-it-be-added-in-the-future-motorsport-can-lr-recognize-feature-on-car-and-label-it-with-driver-s-name-933798)).
   Motorsport shooters must deliver "Team, Car Number, Driver, Co Driver"
   ([Focus on Photography](https://focus-on-photography-forum.net/threads/lightroom-image-tagging-with-stream-deck.5963/)).
   The most praised Tagomatic feature is reading a results PDF to add drivers
   ([TalkPhotography](https://www.talkphotography.co.uk/threads/automatic-tagging-of-cars-and-bikes.771092/)).
   Excire 2027 now makes numbers searchable, so the value is in the next step: number to driver and team, or
   registration to type and operator, run locally on RAWs.
2. **Import Photo Mechanic code-replacement files as entry lists.** It is the format motorsport and sports
   shooters already keep ([Camera Bits](https://docs.camerabits.com/support/solutions/articles/48000223660));
   MotoGP shooters key keyword sets by rider number ([photo.gp](https://photo.gp/2014/08/06/key-wording-workflow-in-adobe-lightroom/)).
   Cheap to build, and it makes feature 1 useful from day one.
3. **Confirm once, apply to the whole burst or session.** A car shoot "can easily produce 1,000 or 2,000
   frames" ([Fstoppers](https://fstoppers.com/lightroom/car-photographers-lightroom-workflow-culling-export-904799));
   per-photo tools (Tail ID, car identifier apps) don't scale to that.
4. **Write it all as standard keywords and IPTC fields.** Agencies key on IPTC ([epic28](https://epic28.com/about/)),
   Flickr registry groups need the registration in tags ([Flickr](https://www.flickr.com/groups/aircraftregister/)),
   and users keep Lightroom and Photo Mechanic. Lifer already writes keywords this way.
5. **Registration lookup for aircraft (and IMO for ships).** Spotters label by registration first
   ([KN Aviation](https://knaviation.net/my-aviation-photography-workflow/)), and SpottingLog shows the lookup is
   valued but typed-only ([SpottingLog](https://spottinglog.com/features)).
6. **Make and model suggestions for cars, suggest and confirm.** Wanted, since general tags stop at "car"
   (excerpt, [Adobe ideas](https://community.adobe.com/feature-requests-676/p-automatic-image-tagging-664740/index3.html)),
   but accuracy is the risk: phone apps warn they confuse similar models
   ([Snap & Scan](https://apps.apple.com/app/id6737360366)). Lower than numbers because numbers can be checked
   against a list and models can't.
7. **Pivot by any axis and collection progress.** Spotters already track fleets ("71% complete" style
   checklists, [SpottingLog](https://spottinglog.com/features)) and unique cars
   (excerpt, [Autogespot](https://www.autogespot.com/all-rules-for-autogespot-listed)). Lifer's life-list model
   carries over, but logbooks already serve the logging side.
8. **Shot-type tags** (hero, rolling, detail, interior). Shared vocabulary
   ([Adorama](https://www.adorama.com/alc/car-photography)), but a nice-to-have.
9. **Video last.** Editors already auto-tag shot types
   ([Final Cut Pro](https://support.apple.com/guide/final-cut-pro/verb6acc101/mac)); Lifer should find clips
   and hand them over.

## Unknowns

- Several table cells are unknown because vendor pages don't say (RAW+JPEG pairing, video and pivoting in most
  tools).
- We couldn't find Racetagger's site, pricing or file handling beyond one forum thread.
- No independent accuracy test exists for any make/model or registration tool on real spotter photos.
