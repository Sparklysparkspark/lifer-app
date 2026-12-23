# Changelog

All notable user-facing changes to Lifer are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each release's section is also its notes on the
[releases page](https://github.com/Sparklysparkspark/lifer-app/releases) and in the app's update
banner.

## [Unreleased]

## [0.14.2] - 2026-12-23

### Added

- Not wildlife in Correct the ID: the photo goes to Trash, and later imports and scans leave its file alone until you restore it.
- Domestic Dog and Domestic Cat pages can be split by breed, with Lifer suggesting each photo's breed for you to confirm.
- Review can ignore whole folders: pick them from a folder tree with photo counts, or use Ignore folder on a photo. Later scans skip them, and Undo or the Ignored list brings them back. Importing, watching or choosing a folder inside an ignored one brings back just that folder.
- Choose which Lightroom Classic folders Lifer reads from Review and from Settings, not only during an import.
- The desktop app keeps small previews of photos on a server, so they show at once over a slow link or offline. Set their size in Settings.

### Changed

- Species pages, Collection, and the first open of a species or Review open faster.
- Review's "All like this" imports run in the background, so you can keep reviewing.

### Fixed

- Lifer no longer restarts, or stops with "Lifer stopped unexpectedly", after your computer wakes from sleep.
- Moving many photos to another species at once no longer fails for some of them.
- Review no longer says "Nothing to review" while photos are still waiting.
- Better matches from file names and keywords: a crow is no longer filed as Crested Owl, a dog as Millerbird, and a car gets no animal suggestions.

## [0.14.1] - 2026-12-21

### Changed

- Updated libraries, including the one the phone app uses to find Lifer on your network.

## [0.14.0] - 2026-12-20

### Added

- With the library on another drive, such as a NAS, imported photos are saved on this computer at once and moved into the library in the background, checked before the copy here is removed.
- Imports work while a library drive Lifer knows is unplugged: the photos wait on this computer and move in when it's back.
- Right-click more of Lifer for its actions: species, album and trip cards, the full-size photo,
  photos waiting to be imported, and rows in Settings. While selecting, right-clicking a selected
  item acts on the whole selection.
- Bird family folders can be numbered by the page each family starts on in the National Geographic
  Field Guide to the Birds of North America (7th edition), like 68 Grebes. Lifer also recognises
  folders already numbered this way and gives new families their real page.
- Find folder… on a Lightroom Classic catalogue folder Lifer can't find (another drive letter, or a
  catalogue from another computer): pick where it is now, and Lifer reads its photos from there.
  The catalogue page says first when folders can't be found, with Find folder… right there.
  Picking the photos' own folder, or the one holding the missing folder, works too; a folder
  without the catalogue's photos is turned down with a reason.

### Fixed

- Photos waiting for a species on the Review page get Lifer's suggestions from the picture, in the
  choices and in Compare, when their folders and keywords name nothing.
- On a Mac, photos imported in place from a folder in your home folder (Downloads, Desktop,
  Pictures) could read as being on an unplugged drive called "Data", so their previews never
  showed. Lifer now knows that's the Mac's own disk, and puts back any photos caught by it. A photo
  that can't be shown on the Review page now says why.
- After importing a Lightroom Classic catalogue, photos Lifer can't name open straight on the
  Import page to match. On the Review page a waiting photo shows a spinner while it loads, or says
  it couldn't be shown, instead of a blank box; the progress bar hides once everything's confirmed.
- Lightroom Classic smart collections, such as Five Stars, come over as smart albums again; Lifer
  had been reading them as having no rules. The ones Lifer can't match are named in one line.
- Importing a Lightroom Classic catalogue no longer seems to do nothing when Lifer can't tell
  photos' species from their folders or keywords. A notice and the catalogue page say how many
  need a species, and Match species opens them on the Import page to confirm, instead of offering
  to import them again.
- Arrow keys and letters work in right-click menus, and no longer reach the page behind an open menu.

- Showing another version of a photo, such as an edit, now updates search and matching to that
  version too. Photos already switched are read again in the background.
- Searches like "duck over water" sort by what's in the picture, without the leftover "over".
- Pausing an import while it reads its files no longer leaves it stuck after you resume.
- An app's folder import says "Finding photos…" and then how much it has copied, instead of "Reading 0 of 0".
- Apps can no longer ask Lifer to import your whole home, Desktop, Documents or Downloads folder.
- A species you're typing for a photo stays typed while more photos arrive in the same import.
- Undoing **Import anyway** right away no longer imports the photo after all.
- Importing a folder of thousands of photos keeps the page quick: it loads only the small pictures
  near the screen.
- Photos with no GPS get species suggestions on the Import page even before you pick a region.
- A photo with no location shows when the Gallery is filtered to a region its species lives in, marked "No location", so an import never seems to vanish.
- Undoing a Lightroom import leaves alone what you changed since: ratings, flags, places and tags you edited stay, and albums you renamed or added photos to are kept.
- Applying a Lightroom catalogue again no longer makes a second copy of every album, and Undo still covers the first import.
- Find folder can correct a folder it already found, and the closest saved folder wins.
- A Windows catalogue on a Mac imports the folders it can find instead of failing with "Pick a folder".
- Videos and other files Lifer can't import no longer keep a Lightroom import from finishing.
- Matching a catalogue's unnamed photos opens just their folders, skipping any on an unplugged drive.
- Reloading during a Lightroom import shows the catalogue it's importing.
- A smart collection's "Keywords contains" rule is listed as one Lifer can't match, instead of making an empty album.
- Your answers about photos in both Lifer and Lightroom are kept after Find folder.
- Undoing Import anyway on Review never trashes a photo you already had.
- The RAW of a RAW+JPEG pair is no longer left out: it pairs on Windows and with repeated camera file names, and shows on Review if it still can't.
- The same photo imported twice at once is kept once.
- A folder import whose drive is unplugged waits and carries on when it's back, and a paused one stays paused after a restart.
- Review only says photos were imported when they were.
- Coming back to the Import page mid-upload no longer shows those photos again to import twice.
- Changing the trip on the Import page keeps the photos and species you picked.
- Picking a folder skips Photos and Lightroom libraries, NAS thumbnail folders, recycle bins and folders Lifer may not read.
- Photos matched while species were still downloading are matched after a restart.
- Photos that failed to import can be imported again.
- Picking the same folder twice no longer lists every photo twice.
- Each imported photo is filed under the region of its own place or GPS.
- "Pick photos first" keeps your grid after a reload.
- A life list's first-seen date no longer moves a day depending on your time zone.
- A video import cut off midway can be tried again without restarting Lifer.
- Sending photos to a linked server leaves out videos and sounds it can't take yet, instead of failing on them every time.
- A full disk during an import pauses it with that reason, instead of saying the file is gone.
- Importing a Lightroom collection, or a folder without its subfolders, brings in just those photos instead of whole folders.
- Undo import on a Lightroom catalogue's page undoes only that catalogue's imports.
- A RAW joins the edited copy beside it in its folder, even when other cards used the same file name, and picking its species on Review adds it to that photo.
- Reloading or quitting during an import keeps the photos not yet imported listed, and adding a folder again shows the photos copied in since.
- A folder Lifer can't read no longer holds up the other folders being imported; it's tried a few times, then shown as failed with its reason.
- Review counts photos that left their folder apart from ones still waiting.
- Review lists the photos you ignored under Ignored, where Stop ignoring brings them back.
- With the library folder's drive unplugged, Import says so and doesn't start, instead of failing every photo after you've left the page.
- Review's species suggestions use a photo's place and date, as the Import page's do.
- Ignored photos no longer show as needing a species on the Lightroom page.
- Adding a folder again after its import failed lists its photos.
- A RAW only joins a same-named photo in its folder when they were taken together.
- Photos imported later join their Lightroom collection's album.
- Folders a connected app imports are copied into Lifer's data folder, not your library, and
  cleared once Lifer has the photos. A photo that couldn't be brought in waits on Review with the
  reason and is tried again.
- Restoring a photo from the Trash puts its species back on your life list, and first-seen dates
  follow your photos when one is trashed, hidden, moved to another species or given a date. Dates
  already left behind this way are put right.
- Mark as seen works on a target species, and Not seen keeps the target. Sound recordings count
  as heard, not photographed.
- A sensitive species tagged as a photo's second species keeps its place private in share links,
  album exports, Year in Review and the phone app. The phone app no longer gets a photo's location
  from its full-size copy or a video.
- Stats By rarity and the Gallery's rarity filter use your own tiers, and count unrated species.
- Place on a map circle only places the photos that circle counts. Tags added to many photos at
  once are no longer lost when you then edit one photo's tags.
- Album exports copy the version a photo shows, album counts leave out trashed and hidden photos,
  and a smart album's cover can be cropped.
- iNaturalist and eBird get the version a photo shows. An observation deleted on iNaturalist sends
  its photos back to To send, a sign-in that stopped working asks you to sign in again, and large
  photos on a slow connection get time to finish.
- Moving the library carries trip folders, watched folders and photos imported in place inside it,
  works on Windows, waits for metadata writes, and stays put when the library's drive is unplugged.
- Remove all data waits while photos are still on their way to your library. A large library
  backed up before an update no longer times out.
- A deleted version of a photo is no longer listed or shown, Delete all versions takes the whole
  photo, and Trash shows each photo once. Adjust time and trip changes carry a photo's versions.
- A server checks a trip's folders are ones it may use before scanning, importing or moving them.
  lifer-admin reset-password offers to remove connected apps' keys too.

## [0.13.1] - 2026-12-14

### Fixed

- The Windows app builds again, so Windows gets everything in 0.13.0.
- On a server, Intel and AMD graphics cards speed up species recognition on many more machines: the
  image has newer graphics drivers, and a driver crash can no longer stop Lifer.
- The import screen no longer updates after it's closed.

## [0.13.0] - 2026-12-12

### Added

- Keep your own folder structure: Lifer reads how your photos are already filed (from setup, Settings
  or Import) and keeps it, with a separate rule per kind of file, dates written your way, and several
  drives per kind, filled in turn or copied to each. Files wait for a drive that isn't connected
  instead of failing, Reorganize moves between drives, and its preview matches what it does.
- Lightroom Classic: Lifer can install its Lightroom plugin, and setup offers one path that imports a
  catalogue's photos where they are and applies its marks. Choose which folders and collections to
  look at, sort photos that are in both Lifer and the catalogue, and Identify species with Lifer names the
  species in the photos you select and files the keywords your way. It ranks for where the photo was
  taken, from its GPS, Lightroom's location fields or a Where were these taken? choice, and a keyword
  or folder that names one species comes first.
- The eBird import runs in the background and keeps its summary, Undo and your checklists; trips
  point birders to it.
- Immich syncs hourly and right after albums change. Photos it can't name wait for a species, and
  failed photos show with Retry.
- Imports run in the background, several at once, and survive a restart. Import several folders in
  one run, tick or drop them together, and pick photos first for a faster start. Matching adapts to
  how well it is doing and can run at a lower priority.
- Video covers: a loop of up to 15 seconds, played on hover on the species page, in the Gallery and in
  albums, and silently on the phone. Making a video the featured photo opens the loop picker.
- Photos an import sets aside as not wildlife are kept and tried again when matching improves, listed
  in Settings > Library with a count on Review, and Import anyway can be undone. Folder imports leave
  out photos without wildlife.
- Hybrids and custom entries are species of their own kind, found in the species picker and shown
  with their tag on the phone.
- A new rarity, Epic, between Rare and Legendary: hard but findable with a dedicated trip and some
  luck. Species move into it with the next species list update.
- The phone: Identify suggests species for a photo with no connection and offers Compare with a
  species; it opens on the camera, with the library and name search beside the shutter. Videos play
  on a paired phone.
- The phone's showcase has a photo size (up to 4,096 px for a sharper offline copy) and a choice of
  which photos it keeps, each with a size estimate. The photo cache can go past 4 GB or have no limit.
- The phone's Gallery is laid out like Photos: large title, glass buttons, a date pill, and photos
  that grow out of their tile into the viewer. The grid pinches smoothly between column counts on
  iPhone and Android, and has the desktop's filters, which albums and trips share.
- The phone's species page has the desktop's description and weekly chart, shows a species' whole
  reference gallery before you have a photo of it, and trips appear as covers.
- Android: the app builds and runs, follows the phone's dark mode, has a native photo grid, and shows
  the active trip in a bar above the navigation bar.
- The Collection counts photos taken in the region you are viewing by default (the country on a
  country page), on desktop and phone; View > Include photos from offers other scopes.
- The iNaturalist page has its own sidebar item and sign-in, and returns to a styled page with the
  Lifer logo.
- A licence key entered on the Cull page before install is kept and handed over once the app is in;
  where the app can't open inside Lifer, the key is copied and the app opens in its own window.
- Progress trays dock in the sidebar and fold behind an Activity button elsewhere;
  progress counts group their digits, as in 2,140 of 60,000.

### Changed

- The Cull page shows the app itself, with its logo, tagline and screenshots.
- Frequently logged birds count as Common, and common species with missing sighting data, such as
  the Long-tailed Tit, are no longer marked Rarely recorded or hidden from checklists.
- Review picks full size photos, and switching closes the pick grid.
- Offline identification on the phone needs no setup beyond pairing, and ranks a photo much faster.
- A paired phone shows a Syncing spinner on the account button and keeps its place while it syncs.
- A library that can't open at launch says why on the setup page; one a newer Lifer already updated
  offers Update Lifer. A failed first species download shows its own reason.
- Connected apps show one group per installed app with a single Revoke, and past work from a
  connected app stays on its page.
- Pairing a phone warns when the page's address can't reach it, and offers ones that can.
- A server offers the assistant as one download, and setting up again replaces its key.

### Fixed

- Adjust time shifts photos by the change you typed, whatever your time zone, and stats and dates
  read camera times the same way everywhere.
- Moving the library to another drive keeps photos added meanwhile, survives a file another app holds
  open, refuses your own library folder or one inside it, and pauses changes until Lifer restarts.
- Emptying the Trash spares photos restored meanwhile, and a failed import puts the file back where it
  was.
- Ratings, tags and date fixes reach files on a drive that came back under a new name.
- A species correction carries the photo's RAW and other versions along and stays after a restart.
- Unhide, Set region, Move and Rate work on selections of any size.
- Lightroom Classic: Apply keeps edits made in Lifer after Preview, large catalogues no longer stall
  Lifer, and Send selection keeps its export until Lifer has finished importing it.
- The phone drops species marks removed on the desktop, finds the desktop again after its address
  changes, and no longer shows blank thumbnails after trimming its cache.
- Opening Lifer a second time brings its window forward, and Lifer starts after a power cut left a
  stale database lock.
- Species list updates that merge species keep your target lists, trip covers and checklist additions.
- A RAW in a different species folder than its edited copy sends the photo to Review with both
  species, instead of quietly taking the edited copy's.
- Several species no longer show another species' main photo, such as the Eurasian Eagle-Owl with a
  grebe's picture.
- iNaturalist: sends fail in plain words, a refused sign-in asks you to sign in again, the toast
  counts as it sends, and a card's photo opens the Gallery's full viewer. Large sends wait out
  iNaturalist's rate limit instead of failing the rest, and Cancel stops at once.
- Sync and Apple Photos: a stopped sync says why, a refused key offers a fresh one, a re-identified
  photo's old species keywords are replaced, a send carries on in the status tray, and a file name
  starting with a dash no longer stops a send to Photos.
- Opening photos in another app names the drive to connect and how many opened when only some did.
  On Windows a large selection opens in a few goes instead of failing.
- Immich album sync works with Immich 3.
- eBird import: subspecies groups such as Slate-colored Junco count toward their species, and
  checklist comments with commas no longer show up as unmatched species.
- Importing a folder where it is brings in RAW files with no edited copy as their own photos, shown
  from the camera's preview, instead of skipping them. After updating, Lifer looks once more, in the
  background, at the folders photos were imported in place from, so RAWs skipped before come in.
- A fresh setup that keeps your library where it is also imports trip folders stored outside it, so
  those trips come back with their photos, and a trip recorded both in a folder and in one inside it
  comes back as one trip.
- Lightroom Classic: Identify species with Lifer handles accented and non-Latin file names, and says nothing
  was tagged when Lightroom stays busy. Choosing a file that isn't a catalogue says so.
- Trips come back after a library reimport even when their folder was outside the library.
- Photos matched before their species were set up are matched again, and the Collection shows no
  welcome card while setup is still downloading.
- An existing library's countries come back chosen in setup, and its restore skips the photos
  question; Continue in the background goes on to the last step.
- Adding a region while another is being removed queues the download instead of refusing, and the
  first species download retries instead of failing when it collides with setup.
- A Lifer left frozen by a force-quit is ended on the next launch instead of holding the port, and a
  page that can't start says why in plain words.
- Phone: pinch zoom and panning work again, a zoomed photo on Android stops at its own edges, turning the phone keeps your spot and photo, a photo
  opens at its own shape, and the viewer turns to landscape.
- Phone: albums deleted on the desktop leave the phone, photos the hub no longer has are dropped,
  saved photos are found again after an app update, and your own photos download before reference
  pictures.
- Phone: RAW filters work, an edited photo shown over its RAW is not RAW only, and the Gallery stays
  put during a sync instead of reloading.
- Dark and light follow the system on a reset install; a long unbroken word in a settings row wraps;
  the iNaturalist page no longer scrolls the window past the app; the last setup step sits in the
  middle of a large window.
- Photos whose file records a time zone, such as phone photos, count on the day the camera showed in
  Year in Review, Stats, date filters, first-seen dates and the new lifer badge. After updating,
  Lifer fills this in for older photos in the background.
- Importing a copy of a photo Lifer already has no longer moves Lifer's record onto the copy.
- A saved place named the same on the desktop and its server no longer stops sync.
- A species list update that adds a species you imported yourself merges your copy in instead of
  failing, and species pages open offline from installed data.
- Lightroom Classic: a smart collection of unrated photos comes in as unrated, and a rating range
  Lifer can't match exactly says so instead of importing different photos.
- Rescanning a trip folder is fast again, drives with a space in their name connect on Linux, and
  Apply template counts photos on an unplugged drive as not done.
- Remove from trip works on any number of photos, Portfolio keeps a change made just before you
  leave, and a label typed while photos import is kept.
- An older Lifer library on a Windows network share is recognised when you reimport it.
- Phone: Identify and Smart Search wait for a new species model instead of mixing it with the old
  one, videos open as videos in large libraries, trip dates follow the phone's own day, Disconnect
  stays disconnected, and iPhones connect to servers on .lan addresses.
- A filing rule's date pattern can no longer stall a server.
- Security updates to several bundled libraries.

## [0.12.2] - 2026-11-30

### Fixed

- Windows gets 0.12.1's fixes, including the blank window and the database that wouldn't start; 0.12.1's
  Windows installer didn't build.

## [0.12.1] - 2026-11-30

### Added

- Pets, zoo and aquarium animals are matched wherever the photo was taken, not only where they live
  wild. A photo that looks like a zoo enclosure, a fish tank or a home gives them full weight; a wild
  scene keeps the local species ahead.
- Video: AVCHD (MTS, M2TS), MXF, AVI, MKV and 3GP import alongside MP4 and MOV, with a playable
  preview. HDR clips (HLG, PQ) get proper covers and suggestions. RAW video (ProRes RAW, Blackmagic,
  Canon, Nikon N-RAW, RED) imports with a plain cover, or takes its cover and suggestions from a
  proxy clip imported with it.
- Correct the ID offers **Compare**: your photo beside your current ID and Lifer's other likely
  species, each with its match percent, and you can choose which animal in the photo to match.
- Photo versions: Settings > Photo versions finds identical copies and opens them in a review that
  keeps the plainest file name; delete a file from the Versions dialog with Undo; a photo with no
  versions offers the nearby photo it was likely made from.
- Trips: choose which photo a species' card shows on a trip, without changing it elsewhere.
- Places: a saved spot has its own page, with the spot on the map, the photos in it and the ones
  nearby.
- Appearance (life stage, sex, plumage, morph) set on one photo fills in the rest of its sequence,
  with Undo.
- Moving the library into a folder that already holds one offers to merge them; nothing there is
  replaced.
- The Collection page offers the download that covers species you've photographed but no downloaded
  region lists.
- A photo's country and province written into its file come back as its region when the library is
  read again.
- The Collection's RAW filter can hide species whose only photos are RAWs, as well as show only them.
- Photos opened from Stats, Year in Review and the Tree of life have the usual viewer controls.
- Older and rarer RAW files import: Canon CRW, Olympus ORI, Sony SR2, Leica RWL, Sigma X3F, Minolta
  MRW and Epson ERF.

### Changed

- The menus are laid out like Lightroom Classic's: File, Edit, a new Library menu (Review
  Identifications, Tags, Places, Archive Health, Library Location, Offline Maps and Regions, Trash),
  View, Go (now with Trips and iNaturalist), a new Wildlife menu (Targets, Tree of Life, Year in
  Review, Hidden and Sensitive Species) and Help (the guide, keyboard shortcuts and support). On
  Windows and Linux, Settings, switching library and Exit are in File.
- Show or Hide Sidebar is Ctrl+B on Windows and Linux. Ctrl+Alt+S also fired when typing letters
  with AltGr, such as ś on a Polish keyboard.
- Linux builds run on older systems too, from Ubuntu 22.04 and Debian 12.

### Fixed

- Windows: a fresh install can create its library. The built-in database couldn't start, and the
  setup screen could be left blank.
- Windows: importing to an exFAT or FAT32 drive (most external drives and memory cards) copies the
  files instead of failing, and an antivirus scan holding a file no longer leaves "-2" duplicates.
- Windows: photos protected on the camera stay writable in the library, so keywords and ratings
  save; first setup no longer brings up a firewall prompt; Show in File Explorer works for folders
  with a comma in their name; and an update can't be blocked by Lifer's matching helper still
  running.
- Windows: moves and saves wait briefly when antivirus or search indexing is holding a file instead
  of failing; force-quitting Lifer or updating it also ends the helper programs it started; and an
  empty card-reader slot no longer brings up a "No disk" message.
- Linux: camcorder videos (AVCHD) import instead of crashing.
- Linux: an upper-case `.XMP` sidecar (as Lightroom and some cameras write) is read and updated
  instead of being missed and getting a second, lower-case copy.
- Linux: the .deb no longer installs its own Node.js as `/usr/bin/node`, which clashed with the
  system's Node.js package. It's `lifer-node` now.
- Mac: sound recordings (WAV, FLAC, MP3) import, with their waveform.
- Videos from phones, GoPro, Sony and Canon cameras get their capture date. Most had none, since
  Lifer only read the date tag photos use.
- Pentax and Leica DNGs show their full-size preview instead of a small thumbnail.
- A clip under two seconds, or a slightly damaged one, gets a cover instead of failing to import.
- A camera's placeholder lens (such as "1-65535mm") is no longer recorded as the lens.
- Keyboard shortcuts work by key position on other keyboard layouts (the 1 key rates 1 star on a
  Czech keyboard), and don't fire while typing with an input method or AltGr.
- Ctrl+scroll zooms region maps half a step per notch on Windows instead of a whole one.
- A RAW opens in the viewer at full resolution.
- Photos on a macOS network share open reliably.
- Pressing Import while files are still being checked waits for the checks, so an edited copy or RAW
  of a photo you have joins it instead of arriving as a new photo.
- Deleting an edit shown over its RAW trashes only what you asked for, and Undo restores both.
- Reorganize moves a file whose new place is taken in beside it (with -2) instead of skipping it.
- Delete local library also removes trashed and hidden photos' records.
- A scientific name in a photo's tags settles its species.
- A smart album's name is no longer read as a place in a search.
- A species card's long name shrinks to fit instead of being cut off.
- After an update, a screen whose code changed reloads once instead of showing an error.

## [0.12.0] - 2026-11-26

### Added

- Crash reports: if Lifer crashes, it offers to send a report the next time it opens. Nothing is
  sent unless you click Send report, and the report holds only the crash details, never anything
  about your photos or collection. Packagers can turn it off with `LIFER_CRASH_REPORTS=off`.
- A desktop app linked to a server keeps albums, trips and tags in step both ways, deletions
  included. Settings shows when it last synced, with **Sync now**.
- Filters take several values at once (British Columbia or Alberta, 3 to 5 stars), and a set you
  use often can be pinned as a one-click chip in the Gallery.
- Smart albums: save a search and filters as an album that fills itself, or start from Lifer's
  suggestions made from your own photos.
- Watched folders: photos added to your library folders are picked up on their own.
- Lightroom Classic: import a catalogue's photos, ratings and keywords (the catalogue is only
  read, never changed), and a free plugin tags photos with your Lifer species.
- eBird: import your "My eBird Data" file and see each checklist beside the photos from it.
- Photo map: place photos by dropping them on the map, save spots you visit often, and a species
  is checked again once a photo has a location. A quieter map with shaded relief, optional online
  detail and satellite imagery.
- Desktop: open a photo in your own editor (Lightroom Classic, Photoshop, darktable, GIMP and
  others) from its menu.
- Find similar photos: compare a burst, **Keep all** or mark photos as not similar, with Undo.
- Save a frame from a video as a photo.
- Portfolio: export your best photos and life list as a website, without exact locations.
- Archive health in Settings lists photo files that changed without being edited, can't be read,
  or are missing.
- Sensitive species' locations are hidden by region, everywhere a location leaves Lifer.
- Region search finds countries by other names, such as Holland.
- An API and an MCP server, so other apps and AI assistants can use your library with the access
  you approve.
- Keyboard: Lightroom's keys for rating, moving and opening photos, page shortcuts, and a sheet
  listing every shortcut.
- Collection: select several species or groups and act on them at once.
- Downloads check free space first and say how much is needed.
- A short guided tour of the main pages, from Settings > General, the command palette or the end of
  setup. Short hints also appear the first time a feature matters, and can be turned off in
  Settings > General.
- Tree of life: browse your life list by taxonomy as a tree or a circle, with rarity, targets and
  seen marks, and your photo beside each species as you hover.
- Add targets: target a whole group in a place ("raptors of BC"), or import a list, in one dialog.
- Add a list of species from iNaturalist by group and place, plants, fungi and insects included.
  Each one gets up to six reference photos in the background, so your photos of it are matched
  like any other species.
- HDR: on an HDR screen the viewer shows HDR photos (Ultra HDR JPEG, HDR AVIF, JPEG XL, PQ and HLG
  PNG and TIFF). It can be turned off in Settings.
- JPEG XL, AVIF and JPEG 2000 photos import like the other formats, and AVIF and HEIC previews keep
  their Display P3 colour.
- Life stage, sex, plumage and morph per photo, with Gallery filters for each.
- Keyword and caption templates, with rules for what's written into files and sidecars, and Send to
  Apple Photos.
- A RAW and its JPG imported together act as one photo, and an edited JPG can be filed with the RAW
  you already have. The Versions dialog has List and Grid views.
- Import suggests the trip a batch belongs to, has a Move photos switch, and checks free disk space
  first.
- Network shares: one-click Connect for a share that isn't open, and a Library locations list.
  Checks never hang on a share that has gone away.
- Rarity shows two pills, how rare here and how rare worldwide. View can hide them.
- Stats: Photos over time by animal group, with a range you can drag.
- Bursts: a burst strip in the viewer and View > Group bursts in the Gallery.
- Sea life: a region includes its nearby sea zones, ticked by default, so a coastal country shows
  its shells and reef life too.
- Searching an exact file name finds that photo and its versions.
- Map: change the region of one photo or a whole trip from the Needs placing list, with Undo.
- iNaturalist: photos taken over 200 m apart or on another camera become separate observations.
- The open data API lists each species list's region, country, hidden state and last change, so
  other apps can keep their own copy in step.

### Changed

- The map is always flat; the 3D view is gone.

- Before updating its database Lifer makes a backup, and it refuses to open a database from a newer
  version.

- A simpler sidebar, as in Photos: Collection, Gallery, Map, Albums and Stats, then iNaturalist
  and suggested apps. Trips now sit on the Albums page, under your own albums. Region downloads
  moved to Settings > Offline maps and regions, along with the offline map. Old Trips and Regions
  links still open the right place.

- Docker: the database password no longer needs setting. On its first start Lifer replaces the
  default with a generated password, kept in the app-data volume. A password of your own still
  works as before.

- Desktop: the bundled Node.js is updated to 22.23.3, which includes the security fixes from
  22.23.2.

- Keyboard: S no longer starts selecting in the Gallery; use Select, Shift-click or Ctrl+A (Cmd+A
  on a Mac). Import moves to Ctrl+Shift+I (Cmd+Shift+I), as in Lightroom.

### Fixed

- In some countries, such as Belize, downloading a region filed its provinces under a province of
  the same name, so photos there were matched only against sea life. Lifer repairs this on start.
- A place whose checklist lacks a whole group (birds, say) borrows that group from the region
  above, so suggestions there are never limited to the groups it does list.
- The Collection map no longer opens cropped when the window restores its saved size.
- Moving imported originals to the Trash only trusts a library copy with the same bytes or the same
  image. Before, a library copy that had been edited or damaged since import could still let the
  original go.
- The Trips list and broad Gallery searches are much faster on large libraries.
- Going back to a page you'd left at the top returns to the top.
- iNaturalist sign-in on the website now shows which Lifer it's returning to and waits for
  **Continue**, so a crafted link can't send your sign-in elsewhere.

## [0.11.0] - 2026-10-14

### Added

- Desktop: Settings > Storage > Remove all Lifer data deletes everything Lifer keeps on the
  computer (database, thumbnails, downloads, settings, logs, caches) before uninstalling, and
  quits. Photo libraries are never deleted.
- Countries with familiar regions browse by them: Thailand by Northern, Central and Southern
  Thailand, the UK by Scotland, Wales and the English regions, Egypt by Sinai, Upper Egypt and
  more, each with its provinces inside. A region's checklist and rarity tiers come from its
  provinces. Island destinations such as the Galapagos, Crete and the Azores are listed alongside
  countries, with packs of their own.
- Trips and album details (description, cover, albums without photos) are recorded in the
  library's `.lifer` folders too, so pointing a fresh install at the library and reimporting brings
  them back. Deleting a trip removes its record.
- Photo search finds scenes and colours, like water, sky, a fence or purple leaves, even when they
  fill only part of the photo. The species-matching download adds a small scene model (~61 MB) for
  it, and photos already in the library are scanned in the background.
- Desktop: swipe with two fingers to go back or forward a page, like in a browser. Going back
  returns to the same spot, including the province you'd drilled into and how far you'd scrolled.
- Species pages open with a short field-guide paragraph about the species, written from its
  Wikipedia article.
- A species you add by hand to a country's checklist shows on each of its provinces and states
  too, except where iNaturalist has no records of it, and reads "Added by you to Canada".
- The Gallery, albums and trips have a RAW files filter (show, hide or only; hidden by default) and
  an Edited photos filter for photos with or without a RAW beside them.
- When an imported photo looks like one you already have, the warning shows that photo, and Import
  anyway gives it the same species.
- Collection cards for species you added have Adjust card preview in their menu.

### Changed

- Desktop: the species-matching models and GPU runtime are kept in the system cache folder
  (~/Library/Caches on macOS), where storage tools can reclaim them; Lifer downloads them again if
  they're cleared. Existing downloads move there on first launch.
- Reorganize says why a file couldn't be moved, and changing a photo's species rewrites its file
  metadata once instead of twice.
- Trip imports and library reimports stay responsive on slow network drives, the Stats page loads
  faster on large libraries, and the Offline packs list no longer waits for the photo index to
  download.
- Species details fetched from iNaturalist are refreshed after 90 days, so taxonomy changes there
  reach your library. Every iNaturalist request from Lifer now shares one polite pace, and all of
  them back off together when iNaturalist asks.
- Lifer identifies itself the same way, with its version and a contact link, in every request to
  iNaturalist, GBIF and Wikipedia.
- Species matching only stops using the GPU after repeated crashes within a few minutes, not after
  crashes spread over weeks.
- Desktop: a server reached over plain http from the internet can no longer install app updates
  or restart the app from its pages. Servers on your local network (like `http://192.168.1.10:4000`
  or `http://nas.local:4000`), on Tailscale, or reached over HTTPS still can.
- Docker: the compose file no longer includes the one-time move from Lifer 0.9's Postgres 16
  database, so new installs no longer download the old PostGIS image.
- API: the API description (`/api/openapi.json`) lists the fields every route answers with, and
  `GET /api/species/:id` no longer includes the server's internal image file locations.
- Desktop: a see-through bar sits behind the window buttons, and each button has a light backing so
  it stays easy to see when Lifer is in the background.
- Menu actions such as tags, correct the ID, location, also features and add to album open their
  own dialog instead of editing inside the menu.
- Grouped Collection: small groups sit side by side in compact clusters, every card stays at the
  size you picked, and collapsing a group keeps your place and frees its space. Broad groups sort
  species you added by hand into Insects, Fungi and so on.
- The region map glides between a country and its provinces instead of starting from the whole
  world.
- The photo viewer fits small windows, zooms toward the pointer, stops panning at the photo's edges
  and hides its controls while zoomed. Cmd+0 fits the photo again, and the fullscreen button is
  hidden when Lifer is already fullscreen.
- Import: photos and RAWs share one drop area, and the RAW result is shorter ("3 matched, 1 not
  imported").
- Star ratings preview the rating under the pointer, and toolbar controls are all the same height.

### Removed

- Photos stored in an S3 or MinIO bucket (`POST /api/uploads` with `mode=s3`) are no longer
  supported. If a library still has any, Lifer stops at startup and explains how to move them onto
  disk or a mounted library root.

### Fixed

- Endemic badges are right for far more species. About 1,450 more Australian species are now
  marked endemic to Australia, and widespread animals no longer show as endemic to one
  well-surveyed country (Leopard to Liberia, Cheetah to Benin, Serval to South Africa).
  Populations a species was introduced to no longer stop it counting as endemic at home (Green
  Junglefowl, Swamp Wallaby).
- A species' RAW files and videos always go in the same folder as its photos, including species
  imported from iNaturalist with a non-default folder naming style. Run Reorganize once to move any
  that were filed elsewhere.
- Two imports racing for the same unlinked RAW can no longer both claim it.
- Undoing an import no longer marks photos "ready to import" when their removal failed; you'll see
  a message and can try undo again.
- Someone guessing your password from many addresses can no longer lock you out: a browser you've
  signed in from before keeps working. The same goes for password-protected share links, and
  unlocked share links now survive a server restart.
- Sending photos to iNaturalist after a failed upload finishes the same observation instead of
  creating a duplicate, and one observation can no longer mix species.
- A damaged album recovery file is kept as `albums.json.corrupt` instead of being overwritten.
- The onboarding map download keeps tracking progress through a brief network hiccup instead of
  getting stuck on "downloading", and its region picker groups countries the same way as Offline
  packs.
- Opening a different trip or album can no longer briefly show the previous one's photos.
- Offline pack lists across the app agree on what's downloaded and update as soon as a download
  finishes.
- A failed download from the full-screen viewer shows an error instead of doing nothing.
- Signing out clears cached collection data.
- Visiting Offline packs no longer checks GitHub for app updates every time.
- Seasonality bars show months with no records correctly.
- Akrotiri, a British base area on Cyprus, no longer appears as a country of its own; its species
  are on Cyprus's checklist, as Dhekelia's already were.
- Location blurring for sensitive species also covers the first days of January for seasons that
  start on January 1.
- The offline map download is saved into place only once it's complete.
- Desktop: a database update that hangs at startup stops with an error after 10 minutes instead of
  waiting forever, and quitting during it no longer leaves it running. Settings, the offline cache
  and the database upgrade marker survive a power cut.
- Desktop: Open in the folder picker imports the folder you're looking at.
- Photos in the Trash no longer keep a species counted as collected, and emptying the Trash removes
  a RAW-only photo's RAW file too.
- A landscape with no animal in it is flagged as not wildlife instead of matched to a species.
- A species' photo carousel no longer repeats its main photo, and your own photo shows its shooting
  details.
- A species with only RAW photos opens on All, and deleting a RAW-only photo or a video no longer
  offers to delete a separate RAW.
- People no longer appear on region checklists.
- The species page's link back to Collection is always shown.
- The photo viewer's backdrop covers the whole window.

## [0.10.3] - 2026-10-08

### Fixed

- The Mac app for Apple Silicon is available again. 0.10.2 shipped without it because a source
  download its build needs started returning a bot check; this release includes it.

## [0.10.2] - 2026-10-08

### Added

- A photo's province or state and country are written into its file's location fields (State /
  Province, Country and country code, as Lightroom and other apps show them), from the region it's
  filed under. Only empty fields are filled, so a location you set elsewhere stays, unless you
  change the photo's region in Lifer, which the file then follows. No GPS coordinates are made up.

### Changed

- Catalog updates are much faster: rows that haven't changed are no longer rewritten, and region
  checklists are compared in bulk. An update where little changed takes about a third of the time.
- Photos and species cards show straight away when you come back to a page, instead of waiting for
  the server to confirm each one.
- The update notes in Settings are formatted (headings, lists, links) instead of showing raw
  Markdown.
- Settings' and other pages' back links name the page they return to, such as "Bulk import".

### Fixed

- A server that can't write to its app-data folder no longer crashes on every upload ("the
  connection dropped" or "Upload failed (500)"). The upload fails with a message saying so, and
  the server's log names the folder at startup.
- A back link on a page opened from a link (or after signing in) goes back into Lifer instead of
  to a blank page.

## [0.10.1] - 2026-10-08

### Fixed

- Windows: the desktop app is available again. 0.10.0 shipped without a Windows installer
  because its build failed; this release includes it.

## [0.10.0] - 2026-10-07

### Added

- Desktop: when an update moves the app to a new PostgreSQL major version, the app upgrades your
  library's database automatically on first launch, offline, showing "Upgrading your database
  (one time)...". It recovers if it's interrupted, and keeps the old database until you choose to
  delete it. The bundled PostgreSQL now includes pg_dump, pg_restore, pg_dumpall and pg_upgrade.
- Reimport library reads culling apps' marks too, and imports rejected photos hidden by default.
- Desktop app: **Keep an offline cache after connecting** now works. While connected to a server,
  the app keeps a read-only copy of your collection (names, collected and seen status, and small
  covers, never full photos) and shows it under an "Offline" banner when the server can't be
  reached, switching back by itself when it returns. See or delete the cache in Settings >
  Server. It's stored unencrypted in the app data folder and deleted on sign-out, when switching
  servers, or when the option is unticked.
- Lifer reads the picks, rejects and colour labels left by culling apps (Lightroom Classic 13.2
  and later, Bridge, Photo Mechanic, digiKam, Vireo, SuperPicky, FastRawViewer and others), from
  the photo, its `.xmp` sidecar and its RAW. Rejected photos are skipped at import by default, or
  can be imported hidden or as usual, and trip scans and Bulk import say how many were rejected.
  Your files are never changed. See
  [Culling with other apps](https://sparklysparkspark.github.io/lifer-app/guides/culling-with-other-apps).
- A **Hidden** filter in the Gallery for photos imported hidden, with **Unhide**; the full-screen
  view shows a photo's pick and colour label.
- API: `POST /api/uploads` takes `cullMarks` (`ignore` by default, `skip` or `hide`),
  `POST /api/uploads/inspect` returns `cull`, and `GET /api/gallery` takes `hidden=1`.
- Docs: a Design and architecture section (data model, state and sync, imports and metadata,
  architecture decision records) and a security model page.
- You can add a species to a sea zone's checklist too, from the species page or from a coastal
  region with the zone ticked.
- Conservation status now comes straight from the IUCN Red List (version 2026-1, via GBIF),
  filling statuses for thousands of species that showed none, including about 680 birds, 750
  amphibians and 3,300 fish on checklists. Species IUCN has never assessed (most nudibranchs,
  sponges, sea stars and many shells) say "Not evaluated by IUCN" instead of showing nothing, and
  a species split from one IUCN still assesses as a whole shows as not evaluated, with a note
  naming the parent instead of borrowing its status.
- Add any species, including ones you imported by hand, to another country's or province's
  checklist: **Add to another checklist** on a species page, or **+ Add a species** on a region's
  checklist. Species you add are marked **Added by you**, can be removed again, and are never
  removed by catalog updates or offline packs. API keys get a `collection.write` permission for
  this.
- `npm run doctor -w data-pipeline` checks a machine against everything the data pipeline needs
  (database, migrations, PostGIS, Python environment, keys, disk, gh) and prints a pass/fail list.
- Docs: "Rebuilding the data" explains how to rebuild every data release from scratch on a fork.
- Species in your downloaded packs whose photos can't be included for licensing reasons now get
  their main photo from iNaturalist in the background, for your own viewing. Turn it off in
  Settings > Offline data.
- `LOG_LEVEL` sets how much a server logs (`debug` when troubleshooting).
- `/api/openapi.json` is generated from the routes, so it always matches what the server accepts.
- Lifer for Intel Macs: download `Lifer-macos-x64.zip` (macOS 14 or later). It updates itself like
  the Apple Silicon app.
- Release builds can sign the Windows installer and app through SignPath Foundation once it's set
  up.

### Changed

- **Docker: the database is now plain Postgres 18** (`postgres:18-alpine`) instead of the PostGIS
  16 image, so it runs natively on ARM servers such as a Raspberry Pi. On the first start with the
  new `docker-compose.yml`, your database moves to the new `lifer-db` volume by itself, and the old
  volume is left untouched. See
  [Upgrading](https://sparklysparkspark.github.io/lifer-app/install/upgrading#postgres-18).
- Docker: the image is much smaller to download (x86-64 about 840 to 490 MB, ARM about 605 to
  470 MB). It no longer ships packages the server never loads, or ONNX Runtime's own CUDA
  libraries: with an NVIDIA GPU, Lifer still downloads the GPU libraries it needs on first use.
- Docker: GPU settings moved to `hwaccel.yml`, used with one `extends` line in
  `docker-compose.yml`. See
  [GPU acceleration](https://sparklysparkspark.github.io/lifer-app/install/hardware-acceleration).
- The server runs as compiled JavaScript instead of TypeScript through tsx, so the Docker image and
  desktop app no longer ship TypeScript tooling.
- Docker: `docker-compose.yml` pulls the `release` image tag (the newest stable version) and no
  longer includes Watchtower, so Lifer only updates when you choose to. Set `LIFER_VERSION` in
  `.env` to pin a version. Images are now also tagged by version (`0.9.1`, `0.9`). See
  [Upgrading](https://sparklysparkspark.github.io/lifer-app/install/upgrading).
- Docker: the database password can be set with `DB_PASSWORD` in `.env` before the first start.
- Docker: on start, Lifer no longer walks your whole photo library to change file owners. It
  only takes ownership of the library's top folder and, once, of files left owned by root by
  images before 0.9.0. Files owned by other users or apps are never changed.

- Offline packs only include reference photos whose license allows sharing them (CC0, public
  domain, or any Creative Commons license). Some species show a different reference photo; for the
  rest, Lifer fetches one from iNaturalist just for you.

- Marine checklists use new sea zones: the named seas of the IHO's "Limits of Oceans and Seas"
  (such as the North Sea or the Gulf of Mexico), plus each country's part of the open oceans (such
  as the Chilean part of the South Pacific). They replace the Marine Ecoregions of the World, whose
  license doesn't allow Lifer to share them. The old zones are removed when you update the
  catalog; download the new ones from Offline packs.
- Notifications are announced to screen readers.

- Security: the text-search model now runs on a maintained library (Hugging Face's
  transformers.js 4), removing vulnerable copies of protobufjs, sharp and libvips. Search results
  may differ very slightly.
- API requests are checked against each route's schema: invalid input answers 400 with code
  `invalid_request` and names the field.
- Intel Macs use the full-precision species-matching model (about 1.2 GB, downloaded once),
  because the compact one can't run on the ONNX Runtime the Intel build needs.
- Species suggestions and text search are more accurate: the text model now runs at full
  optimization, and the catalog's species text vectors are recomputed to match.
- Species descriptions now come straight from the Wikipedia article and keep what helps in the
  field (size, colours and markings, look-alikes, behaviour), leaving out taxonomy, name history,
  range lists and conservation boilerplate. They're never cut off mid-sentence.
- The desktop app bundles only the packages its server actually loads, traced the same way as
  the Docker image: its bundled packages drop from about 409 MB to 215 MB.
- Data pipeline: occurrence stats are fetched from GBIF about 200 species per request instead of
  one, and each species is stamped when checked, so species with no records aren't refetched
  every run. Descriptions are backfilled from Wikipedia in batches, and a refresh only refetches
  articles edited since the last run.
- Species you import from iNaturalist are now your own: they're marked "Added by you", other
  people on the same server don't see them, and removing one no longer removes it for everyone.
- A country or province without a downloaded pack still shows the species you've photographed
  there or added to its checklist, with the download button above them.
- Importing from iNaturalist asks for a country, province or state, since World and the
  continents have no checklist of their own.
- The Gallery, trip, album, species and stats pages, and the top bar, fit a phone screen without
  scrolling sideways.
- The desktop app now comes with its database engine, so the first launch works offline and no
  longer downloads PostgreSQL. Existing libraries open as before. If you used an earlier
  version, you can delete `~/.theseus/postgresql` once Lifer has updated.
- The Mac app now runs on macOS 14 (Sonoma) or later, on both Apple Silicon and Intel. It
  needed macOS 15 before.
- Sea zone checklists only list fish and marine mammals that live in the sea: freshwater-only
  species picked up from records near the coast are left off, using WoRMS (World Register of
  Marine Species) habitats, and rare visitors at the edge of their range, like a basking shark in
  the Adriatic, stay when a neighbouring sea has them well recorded. Sea zones also count records
  cited from published surveys and papers, so seas known mostly from fisheries research, like the
  Black Sea, keep their common fish.
- Grouping a checklist by tier shows each tier at full width, from Legendary down, instead of
  putting small tiers side by side. Taxonomic groupings still pair up small groups.

### Security

- The desktop app checks its species catalog against the published checksum before loading it.
- The desktop app's local library now only answers the app itself: its window signs in with a
  secret made at each launch, so other programs and other accounts on the computer can no longer
  use Lifer's local server, and `/health` no longer gives out the launch token.
- **Breaking for reverse proxies:** Lifer no longer trusts proxies on private networks by default,
  so a device on your network can't fake its address to get around the login limit. Behind a
  reverse proxy, set `TRUST_PROXY` to the proxy's address
  ([Reverse proxy and HTTPS](https://sparklysparkspark.github.io/lifer-app/install/reverse-proxy#trust-proxy)).
  Lifer logs a warning if it's missing.
- Share links are stored as a hash, and your copy for the share list is encrypted, so a copy of
  the database can't open them. Existing links keep working.
- A linked iNaturalist account's sign-in is stored encrypted, with a key kept in the app data
  folder rather than the database. Losing that key only means linking iNaturalist again; see
  Backup and restore.
- Migrating the desktop library to a server refuses loopback and link-local addresses after
  looking the name up, and again on every connection, so DNS tricks and redirects can't point it
  at this computer.
- A Docker server checks its bundled species catalog against the published checksum before
  loading it.
- Build workflows pin their third-party GitHub Actions to exact commits.
- A server limits how many requests one address can make per minute (3000 by default; set
  `RATE_LIMIT_PER_MINUTE`, or `0` to turn it off). Sign-in keeps its own, stricter limit.
- A trip's destination folder can no longer end up outside the folders Lifer may use, through a
  trailing `..` or a symlink.
- Searches and names with long runs of spaces, dashes or slashes can no longer tie up the server.
- Dependencies updated with their published security fixes, including the upload parser
  (`@fastify/busboy`) and the desktop app's TLS library (`rustls`).

### Fixed

- Going back from a species page returns the checklist to where you were scrolled, instead of
  jumping, even far down a long list.
- Sending photos to iNaturalist no longer invents a location or a date. Photos without GPS (most
  cameras) are sent without coordinates and Lifer opens the observation on iNaturalist to place
  it; **Confirm complete** then copies that location back onto the photos in Lifer, never
  replacing a camera's GPS. Photos with GPS can be confirmed too, and photos without GPS can be
  sent at all.
- API: `POST /api/uploads/inspect` with a `file` now flags a photo with no wildlife in it; the
  check used to read the file after it had been moved and found nothing.
- Changing a photo's species, or reorganizing the library, keeps its files on their own drive or
  library folder and in their trip folder, with their year and location folders, instead of
  moving them to the main library. A photo on a drive no longer loses track of its file after a
  species change.
- Reorganize and trip imports file photos under the camera's own year, whatever the server's time
  zone, and reorganize includes hidden photos.
- Moving a library to a server no longer creates duplicate photos when an interrupted move is run
  again.
- A new desktop install no longer offers the catalog it already has as an update.
- On a first Docker start, archived, hidden, seen and target species come back from the library
  once the catalog has loaded, instead of being skipped until a restart.
- Photo tags are written into the photo files Lifer keeps, as keywords other apps show; renaming
  or deleting a tag updates the files, and reimport brings tags back.
- Removing an offline pack that fails partway no longer leaves species pointing at deleted
  reference photos.
- Lifer's recovery files in the library (`.lifer`) are flushed to disk when saved, so a power cut
  can't leave an empty file.
- Trashed photos show their thumbnails on the Trash page, and hidden photos' originals open again.
- The IUCN status backfill matched nothing, statuses were stored in two places with mixed
  spellings, and the status of a species added through Other Taxa never showed on its page.
- Species descriptions were missing for many species: a throttled iNaturalist request was
  recorded as "no description" and never retried. Text is now tracked separately from photos,
  and a species whose text was never looked up gets it the next time you open it.
- Deleting a species' featured photo now moves its cover to your next best photo, instead of
  leaving a broken thumbnail on its cards until the trash is emptied.
- On a species page, the "Best shot" badge no longer covers the photo's checkbox in select mode.
- Grouping the Gallery by region no longer shows two "Unknown region" groups.
- The Gallery's Tag filter, the Collection page's Show and Found in year filters, the species
  map's year filter and the RAW and Media type filters now have names screen readers announce.
- On Intel Macs, the manual download link in Settings > App updates gets the Intel build.

- Creating a trip without a destination folder no longer fails with "Lifer doesn't have access to
  that folder" when the library folder is reached through a symlink (such as macOS's `/tmp` or a
  symlinked NAS mount). The same mismatch is fixed for library roots, linking files to their
  storage volume, and tidying empty folders after a delete.

- Docker: the database gets 256 MB of shared memory instead of Docker's 64 MB default, so large
  queries no longer fail with "could not resize shared memory segment".
- A reference photo installed from an offline pack now always shows its own photographer's
  credit and license. When it replaced a missing photo, the old photo's credit could stay.
- The sign-in page no longer makes requests that fail before you've signed in.
- A server without the offline map downloaded no longer answers requests for it with the web app
  itself, which made the offline packs page report a damaged map.
- Video previews of 10-bit footage (iPhone HDR, ProRes, and 10-bit H.264 from cameras like
  Sony's) now play in the browser and the desktop app. 10-bit H.264 used to skip the preview.
- RAW files are paired with their edited copy correctly when a file name has no extension.

## [0.9.0] - 2026-10-03

### Added

- The desktop app switches to the library on your computer in one step: Lifer menu, Use This
  Computer's Library, or sign out of your server, or "Use the library on this computer instead"
  on its sign-in page. It opens the library you used last without asking for a folder, and
  remembers your server so connecting again is quick.
- Species matching uses your GPU when it's faster, with nothing to set up. On first start Lifer
  tests the GPUs it finds, checks each gives the same answers as the CPU, and moves matching onto
  the fastest: NVIDIA cards on Linux, Docker and TrueNAS (the drivers' matching libraries download
  once, about 1.5 GB), the Mac's GPU, and any GPU on Windows. Intel and AMD cards on Linux are
  tried too. Settings, Offline data
  shows where matching runs, with Re-test hardware. Anything that isn't faster stays on the CPU.
- The desktop app connected to a server matches photos wherever is faster, on your computer or
  on the server, and keeps checking.
- The desktop app no longer shows a blank window when its server is offline. It says "Server
  disconnected" and switches to the library on your computer so you can keep working, then
  offers to push what you added, or switch straight back, once the server answers again.
- Broad groups for checklists: group by "Broad group" to see Raptors, Owls, Waterfowl, Shorebirds,
  Songbirds, Snakes, Frogs & Toads, Bats, Whales & Dolphins and more, or type one in search
  ("raptors") to see every species in it. Owls count as raptors in search.
- Photos with no wildlife in them (a person, a screenshot, light trails on a road at night) are
  flagged on the import screen and left out of the import, with "Import anyway" if it's wrong,
  instead of being offered their closest species match. Needs the species-matching model.
- `lifer-admin reset-password`, run from a shell inside the Lifer container (on TrueNAS: Apps,
  Lifer, Shell), sets a new password for a server's account, like Immich's `immich-admin`.
- Uploads of any size go up in resumable pieces: an interrupted upload picks up where it left
  off, and a reverse proxy's upload size limit no longer needs raising.
- Import takes WebP and HEIC photos, and edited TIFFs (a .tif that isn't a camera RAW), alongside
  JPEG and PNG.
- Pressing Enter on the import screen scrolls the next photo into view.
- Trips work from your own trip folder, however it's organized: Lifer only reads it, and each
  photo you import is copied into the trip's "Save wildlife to" folder (a "Wildlife" folder
  inside the trip unless you choose another), sorted into Birds, Mammals and so on by species,
  with its RAW. Rescans offer only photos you haven't imported yet.
- Reviewing a trip's photos works like the import screen: species suggestions, the "doesn't look
  like wildlife" flag, and Enter to accept a suggestion and move on. Trips also take WebP, TIFF
  and HEIC photos.
- "Hide scientific names" in the collection's filters keeps the common name and the rest of the
  card.
- The collection says "Showing N of M" when filters take species out; the region's own counts
  never change with filters, so a working filter used to look like it did nothing.
- The collection's "All species" view links straight to your downloaded countries, instead of
  only "Browse by region" through World and a continent.

### Changed

- A new version of the general matching model, used for suggestions and Gallery search, agrees
  more closely with the full-size model, and every species' reference vectors were recomputed to
  match it. Installs with species matching download it (about 300 MB) and refresh their photos'
  vectors in the background on first start.
- The top bar is simpler: the Lifer logo takes you back to your Collection, and quick search opens
  with Cmd+K (Ctrl+K on Windows and Linux) instead of a Search button. It has a close button now.
- A server needs no settings beyond its storage folder (and port, if you want another). Sign-in
  works over plain http and behind an HTTPS proxy alike: Lifer decides for each request whether
  the login cookie is HTTPS only, so `APP_URL` and `COOKIE_SECURE` are gone.
- "Forgot password?" on the sign-in screen shows the `lifer-admin reset-password` command to run
  on the server, for Docker and TrueNAS.
- The iNaturalist redirect URI Settings suggests on a server is the address you opened Lifer at.
- Rarity tiers mean how hard a species is to find and photograph there, not how it ranks against
  the rest of the list, and follow SuperPicky's five: Common (an everyday species, seen anywhere),
  Occasional (turns up if you go to the right habitat), Uncommon (a dedicated search), Rare (travel
  and patience) and Legendary (once in a lifetime). Epic is gone. Birds are rated on eBird sightings
  against how often the place's most-reported birds are, so a Mallard is Common and a Great Blue
  Heron Occasional; mammals, reptiles, amphibians and fish on iNaturalist photos. A country's tier
  is the species' tier where it's easiest to find there. Conservation status no longer changes a
  tier: the species page shows the IUCN status beside it.
  When Lifer can't tell (too few records, or a species so few people photograph that its photos
  can't show whether it's hard to find or just overlooked), the card says "Not enough data here"
  instead of guessing.
- Offline packs download only the photos your install doesn't already have: a second country
  whose species you mostly have costs a fraction of what it used to, and each pack's size is what
  downloading it would actually add (or, once installed, the space its photos take). Removing a
  pack frees its gallery photos too. "Small" is the same pack without gallery photos.
- Tap a tier badge to see why it has that tier, and set your own tier for a species if you know
  better. Your tiers are kept in your library backup.

### Fixed

- A server now offers the offline map without any setup. Before, onboarding's "Download the
  offline map" did nothing on a server and the Settings card was hidden.
- Grouped checklists, and sorting by rarity, could suddenly show fewer cards while a list finished
  loading or reloaded in the background. The cards showing now stay, and groups fill top to
  bottom as you scroll.
- A bird partly hidden behind leaves could be matched on just one piece of it, and come up as the
  wrong species. When the animal is found in pieces, they're now joined into one crop.
- Species suggestions are steadier on hard photos. A tall or wide animal (a standing heron) is
  matched on a square around all of it instead of its middle; when Lifer isn't sure where the
  animal is (tiny, distant or partly hidden), the whole photo counts too; and frames of one burst
  share their evidence, so one frame with the bird turned away gets the same answer as the rest.
- A species card framed automatically on a small or distant animal could zoom in so far you
  couldn't tell what it was. Automatic crops now keep at least the smallest size the crop editor
  allows, and existing ones tighter than that are widened.
- Correcting a photo's species kept the photo but lost its card framing. The crop now moves with
  it, or the new card is framed on the animal.
- Native species were marked "Vagrant here" across much of their own range (Ocelots in Costa
  Rica, Cabanis's Wren, Clay-colored Thrush in Guatemala). Introduced species now come from
  iNaturalist's establishment status for each province and country: established ones show
  "Introduced here", strays and escapes "Vagrant here".
- Switching a checklist from a grouping back to no grouping could stop it at the first 60
  species. Grouping by family, tier or group is also much smoother on long lists.
- Photos filed under a species that has since been split move to the new species that lives
  where they were taken (a California photo of the old Coast Horned Lizard becomes Blainville's
  Horned Lizard). When the place doesn't settle it, the card says "Name changed" and lets you pick,
  instead of showing Ghost, Legendary or other tags that only fit the old name.
- A species taken off a region's checklist by a catalog or pack update (one listed there by
  mistake, say) now comes off your install's checklist too. Updates used to only ever add
  species, so a wrong one stayed for good. Species you added yourself under Other Taxa stay.
- Downloading a pack installs a newer species catalog first when one is out, so none of the
  pack's newest species are left out of your checklist.
- Checklists no longer list escaped pets and one-off releases as wild species, such as a Degu in
  Alberta or Nile Monitors in Ohio (Florida's established ones stay). They used to show as
  Legendary finds. Zoo animals and museum specimens are gone too (the US list had lions,
  giraffes, turacos and ostriches), as are extinct species and old names for birds eBird has
  since split, like White-cheeked Antbird in Costa Rica, where the bird is Bicolored Antbird.
- A species listed twice, under an old and a current name (Northwestern and American Crow,
  Oceanodroma and Hydrobates storm-petrels), becomes one entry after a catalog update. Photos,
  collected and seen status, targets and hidden marks on the old entry move to the current one,
  and the old name still finds it in search and keyword tags.
- In the desktop app, signing out of a server now offers "Use the library on this computer
  instead" on the sign-in screen, so you can get back to your local library without signing in.
- The strip across the top of the desktop app's sign-in screen is a solid color instead of a
  gradient.
- Very well recorded species with no reference photo in the catalog (the Green Iguana, with
  83,000 records) were marked Ghost and hidden as obscure. A missing photo now only counts
  against a species with fewer than 1,000 records.
- Species suggestions with a continent or World picked as the region found nothing to match,
  since those have no checklist of their own. They now match against every downloaded country
  under them.
- Matching RAW files to photos already in your library failed for every RAW that found its
  photo, with "resolveSpeciesFolderName: no species found", so none were linked.
- Downloading a region pack while the reference vectors were still installing (as on a fresh
  server's first start) could fail with "deadlock detected". Those installs, pack removal and
  catalog updates now take turns instead.
- The collection fills in as an import's photos finish uploading, instead of staying as it was
  until you left the page and came back.
- Species cards with names hidden have rounded bottom corners again, including in the desktop
  app, which left the corners of cropped photos square.
- A species you photographed in a country shows on that country's checklist (and its continent's)
  even when the checklist doesn't list it, such as a humpback whale, which is only on sea zone
  checklists.

### Removed

- Password reset by email, the recovery email setting, and the `SMTP_` settings. A forgotten
  password is reset with `lifer-admin reset-password` in a shell on the server.

## [0.8.2] - 2026-09-25

### Added

- Settings shows which model species suggestions are using right now: the identification model
  (BioCLIP 2), or the general model while it or its reference vectors install.

### Fixed

- "Waiting for another download to finish" now shows the download it's waiting on (a fresh
  server installs the reference vectors in the background at startup) with its progress.
- Offloading the species-matching model stops any download or vector install still running, and
  downloading it again turns species suggestions back on.
- The import screen picks your country when it has only one region pack, instead of coming back
  with no region after a fresh database (region ids differ per install, so the remembered one no
  longer matched). With no region pack it says so and links to Offline Packs.
- Opening Collection from the menu shows your last view right away instead of reloading it.
- A continent's page showed two progress bars, one left over from the region before it.

## [0.8.1] - 2026-09-25

### Changed

- Photo search fills in as you type: a few letters already find species ("moo" shows Moose),
  word stems match ("fly" finds flying), and results come in fast first and then fill out.
- Picture searches like "water" find far more of the photos that really show it.

### Fixed

- Installs that had the older species-matching model but not the newer identification model
  counted as fully downloaded, so setup skipped the question and Settings offered no download,
  and suggestions ran on the less accurate model. Settings now offers just the missing model
  (about 310 MB), without downloading the one you already have again.
- Species cards whose featured photo is framed on the animal could stay blank: the photo was
  never loaded because the browser didn't count it as on screen.
- A featured photo that failed to load once (the server busy with an import, or restarting)
  stayed blank until the page was reloaded. It's now tried again a couple of times first.
- After a fresh database on the same app data (a wipe, or a reinstall), reference photos Lifer
  had already saved are used again instead of left unused, and installing an offline pack now
  fills in photos for species restored from the bundled catalog.
- The "recovered species missing reference photos" note after a reimport no longer counts
  species an offline pack already covers, and so no longer recommends packs that couldn't help.
- A self-hosted server hands memory back after a while unused: the animal detector is unloaded
  like the species models, cached reference and search vectors are dropped once stale, and the
  Docker image returns freed memory to the system instead of keeping its peak size.

## [0.8.0] - 2026-09-25

### Added

- Archived species, species hidden from a region, "seen" marks and targets are now also kept in
  your library (`.lifer/collection-state.json`, next to your photos), and brought back when a
  fresh install is pointed at that library, the way albums and trips already were.
- "Hide names" in the collection's filters shows species cards as just the photo.
- The photo viewer shows each photo's file names (the edited file and its RAW), with the full
  location on hover, so you can find the file on disk yourself.
- An API for building your own integrations on a self-hosted server, with a guide and recipes in
  `docs/API.md` and a machine-readable description at `/api/openapi.json`. New API key permissions
  let scripts read a paged photo feed that can pick up only what changed since the last run, fetch
  images and originals, read your life list
  and its counts (for a Home Assistant sensor or a new-lifer bot), import photos without creating
  duplicates, and edit a photo's species, rating, tags and location.
- Setup now asks whether to turn on species matching and downloads it right away if you say yes,
  instead of leaving the download to be found in Settings. The download continues in the
  background while you pick your regions.

### Changed

- Faster pages, especially on a self-hosted server. The gallery loaded every photo in the library
  at once (127 MB for 2,000 photos); photos now load as they come into view, at the size they're
  shown, with a new 1,024px copy for grid tiles on high-density screens. The browser keeps photos
  and app code between visits instead of downloading them again. The server compresses its
  responses, keeps the published pack list for 15 minutes instead of fetching it from GitHub on
  every page, and each page's code loads only when you open it.
- Faster uploads: species suggestions for each photo went from 2.6s to 0.3s by keeping a region's
  reference vectors in memory, the vectors computed while checking a photo are reused when it's
  imported instead of computed again, display and thumbnail copies are made in half the time, and
  importing a checked photo no longer sends the file over the network a second time. Server work
  per 24MP photo went from about 3.8s to 0.8s on a fast machine, and scales down the same way on a
  NAS.
- Photo search understands much more of what you type, in any mix: species names (with small
  typos), groups ("raptors", "ducks", "frogs", "shorebirds", or a Latin order or family), places
  your photos are in ("ducks in Washington"), dates ("owls 2023", "mammals in winter", "birds
  last year"), your tags, and what's in the picture ("owl flying", "deer in snow"). A word that's
  only part of a species' name no longer takes over the search: "flying" finds birds in flight
  instead of only Flying Squirrels, and "snow" finds snowy photos instead of only Snow Geese.
  Searches for things you don't have ("giraffe") now come back empty instead of showing 100
  unrelated photos, old alternate names no longer pull in the wrong species ("hawk" no longer
  shows Peregrine Falcons), results aren't cut off at 100, species searches work without the
  species-matching download, and searches are much faster. The result count shows how the search
  was read.
- The folder you choose for your library is now the library itself: Birds, Mammals and the other
  species folders go straight into it, instead of into a "Lifer Photos" folder inside it. Existing
  libraries keep their "Lifer Photos" folder and work as before. To drop the extra level, stop
  Lifer, move everything in "Lifer Photos" up a level (or point Docker's `/data` at the "Lifer
  Photos" folder itself), and start it again: Lifer updates its records to match. "Delete local
  library" now removes only the photos Lifer saved, never other files in that folder.
- Clicking Import on the import page takes you back to your collection while the photos upload in
  the background, instead of leaving you on the import page. It stays put if some photos there
  weren't included, so they aren't lost.

### Fixed

- "Likely this month" showed no species for most regions: it read monthly data that only a few
  regions have. It now uses the weekly sighting data every region has, and counts a species as
  likely when this month holds a fair share of its sightings (so year-round birds stay in).
- At the smallest card size the name box is tighter, and hiding labels no longer leaves an empty
  row under the name.
- The API keys page no longer shows "No API keys yet" under the form for making one, and links to
  the API guide from the form and the empty page.
- Video imports and video species checks failed on Apple Silicon Macs without Rosetta (the
  bundled ffprobe was an Intel build). Videos are now read with ffmpeg, which also drops a 335 MB
  dependency. Videos are streamed to disk instead of held in memory (a 1.4 GB clip used to take
  1.4 GB of server memory, twice), and a video checked for species isn't uploaded a second time.
- A RAW imported on its own now gets its species keywords in an .xmp sidecar.
- Imports no longer wait for the species keywords to be written into the file (up to 3.7s for a
  large PNG, and it was being done twice); it happens right after, in order with any later edit.
- In the gallery, star ratings shown without photo names no longer sit flush against the photo.
- A species card now frames the animal when Lifer picks the cover photo itself (your first photo of
  a species, or a new cover after the old one is deleted), the same way choosing a cover by hand
  already did, instead of a centered square that could cut the animal off.
- A catalog update running alongside the species-matching download no longer looks stuck on its
  last step: it now says it's waiting for the other download to finish, since the two take turns
  fetching reference vectors.
- Moving or renaming the photo library folder while Lifer was running could freeze it on the
  next upload, until it was restarted by hand. The upload now fails with a message saying the
  folder was moved and how to fix it, a banner warns about a missing library folder on every
  page, and a stalled upload no longer holds up the rest of its batch. Two photos with the same
  file name uploaded at once also reliably get separate files.
- If Lifer ever stops responding for two minutes, it now logs which requests it was working on
  and restarts itself (`LIFER_FREEZE_RESTART_SECONDS`), instead of leaving the page down. The
  Docker Compose file now restarts Lifer automatically (`restart: unless-stopped`); if you set up
  your server from an older copy of the file, add that line to the `api` and `postgres` services.

## [0.7.0] - 2026-09-25

### Changed

- Species suggestions are much more accurate. Lifer now names species with BioCLIP 2, a model
  trained specifically to identify species across the tree of life. On a real library it picked
  the right species first for 51 of 55 photos, up from 39. The model is part of the
  species-matching download (now about 620 MB in total); if you already have that downloaded,
  the new model downloads on its own in the background. Gallery search, duplicate detection and
  burst grouping keep using the existing model, which is still better at those.
- Burst grouping on a species page now catches most real bursts instead of only near-identical
  frames (22 of 28 burst pairs in testing, up from 7).

### Added

- Importing a photo keeps the star rating already in the file, so ratings set in a culling tool
  like SuperPicky, or in Lightroom or digiKam, come into Lifer with it (from a RAW's sidecar too).

### Fixed

- Lifer no longer wipes keywords you added in Lightroom, digiKam or other tools when it writes
  species tags into a photo. Only its own species tags are replaced.
- Species tags now show up as a proper keyword tree in Lightroom and digiKam (Species › Birds ›
  family › species) instead of one long keyword, and each keyword is written once.
- Star ratings set in Lifer now show in Lightroom and digiKam for JPEGs (they were only in a
  sidecar file those apps don't read for JPEGs), and clearing a rating in Lifer clears it in the
  file too.
- A RAW photo's sidecar no longer carries a copy of the capture time, which Lightroom could read
  as a changed capture time.
- Photos tagged in Lightroom with nested keywords (like Birds › Ducks › Mallard) now match their
  species on import.
- Range maps, charts and similar non-photos are gone from species galleries (the Mandarin Duck's
  gallery had a map in it, for one), including on installs that already downloaded them: a
  catalog update removes them.
- When a catalog update gives a species a new main photo, Lifer shows the new one instead of
  keeping the old cached image.
- A few fossil and long-extinct species no longer show up in species search.
- Suggestions no longer get worse for a species once you've photographed it. Your own photos of
  a species now count as extra examples on top of its reference photos, instead of replacing
  them.

## [0.6.1] - 2026-09-24

### Fixed

- On a brand-new self-hosted install, the first-run "Download a region" step lists every country
  right away instead of showing an empty list while Lifer loads its species catalog in the
  background. You can pick countries and start a download immediately; if the catalog is still
  loading, the download shows "Finishing setup" and continues on its own when it's ready.
- Upgrading a self-hosted install with an older `docker-compose.yml` (no `APP_DATA_DIR` line) no
  longer puts the offline map, model, and thumbnails inside the container, where each update
  would wipe them. They stay next to your photos as before. To move them out of your photo folder,
  add `APP_DATA_DIR: /app-data` and a volume for it, as in the current `docker-compose.yml`.

## [0.6.0] - 2026-09-24

### Added

- Self-hosted installs can give Lifer extra folders with `LIFER_LIBRARY_ROOTS` (bind-mount a folder,
  then list it as `Label=/container/path`). Those folders can be used to reimport a library, build
  and scan trips, and save uploads to another disk. Anything outside your library and the declared
  folders is refused. See `docker-compose.yml` and `.env.example`.
- Trips, library reimport, and Settings > Storage now work on self-hosted installs, not only the
  desktop app.
- Escape closes every menu and dialog (only the topmost one), and Enter confirms dialogs that have
  one main action.

### Fixed

- Moving your library to a new folder on desktop no longer reopens the old, empty folder after a
  restart.
- A species' featured photo no longer stays blank when its thumbnail goes missing: the thumbnail is
  rebuilt, or another of your photos of that species is featured instead.
- On self-hosted installs, the offline map, species-matching model, and catalog downloads no longer
  land in your photo folder, and existing photo thumbnails move out of it on first start.
- The server no longer crashes when a photo is uploaded before the species-matching model is
  downloaded.
- Species covered by a downloaded pack no longer make live iNaturalist requests on self-hosted
  installs.
- Species catalog updates no longer fail on a region name conflict.
- A RAW uploaded together with its JPEG now goes to the drive you chose.
- Importing a folder from another app without reorganizing it no longer lets Lifer move or rename
  those files later.
- The Settings "Library" line on self-hosted installs shows your photo folder again.
- Self-hosted server logs no longer fill with 404s from desktop-only features.
- "Reveal in Finder" only appears in the desktop app.

## [0.5.8] - 2026-09-24

## [0.5.7] - 2026-09-24

### Changed

- The species catalog download is much smaller (about 60 MB instead of 1.2 GB), so installers and
  app updates shrink back to a normal size. The per-photo species reference vectors that make
  suggestions accurate now download automatically right after the species-matching model, as a
  second step of that same download, and refresh with each catalog update.
- Species catalog updates in Settings now show real progress, can be cancelled, resume an
  interrupted download instead of starting over, and apply all at once: if anything goes wrong
  partway, the catalog is left exactly as it was. The update check is now per install, so a
  second account no longer sees an update that's already been applied.
- Long-running downloads and jobs (catalog, map, species-matching model, packs, server migration,
  library recovery, trip scans and imports) share one progress display with consistent sizes,
  steps, and Cancel/Retry buttons.
- In-app update notes now show this changelog instead of a link.

### Fixed

- App updates stopped reaching anyone after 0.5.5: one platform's build failed, which kept the
  update information for every platform from being published. A failed platform no longer
  blocks the others, and a release only becomes "latest" once its update information exists.
- Update failures now show the real reason. On macOS, Lifer tells you when it's running from a
  temporary location (move it to Applications) and offers the download when macOS blocks the
  in-place update.
- Downloads (catalog, map, model, packs) no longer give up on slow but working connections, and
  no longer crash or hang when the connection drops.
- Security: remote pages loaded in the desktop app no longer get access to your files or the
  ability to run programs, the local server rejects requests from other sites, offline packs can't
  read files outside their folder, share-password and login limits can't be bypassed, and links
  only open in the browser if they're web or email links.
- "Delete local library" after moving to a server now refuses if any photo wasn't actually
  transferred.
- Fixed: switching modes in Settings could crash the app; Settings "Sign in", "Use current
  connection" and the server reachability check always failed; a bad saved server address left
  the app stuck on the splash screen; a quick relaunch or force-quit could leave the app unable
  to start; photo download from the desktop app did nothing.
- Species folders for species with several alternate names no longer create nested folders, and
  folder names that end in a dot or space work on Windows.
- Uploading several duplicates at once could freeze the upload queue.
- Download filenames with non-Latin characters, video-seek requests near the end of a file,
  "Reveal in folder" on Windows and Linux, and RAW files for species-scoped captures.
- Drives whose name contains a space, and importing a trip from the root of a drive.
- Republished `catalog-latest`: the version live since 2026-09-22 had an incomplete Canada
  checklist (902 of 2,056 species) from a recompute that wasn't followed by a fresh seed publish.
  It likely affected every country's checklist proportionally, not just Canada's, on any install
  that bootstrapped or updated from that version.

## [0.5.5] - 2026-09-23

### Changed

- Downloading the offline basemap in Settings no longer shows a redundant confirmation popup:
  the button's own label and description already say exactly what it does.

### Fixed

- The published species catalog seed no longer includes Other Taxa species (Settings > Species
  & Import's any-taxa search) added on whichever machine last built it. Those are meant to be
  personal, install-specific additions, but the seed's underlying dump had no way to exclude
  them, so one added while testing the feature could ride along into every fresh install's
  catalog: confirmed live with a bumble bee, added once on a dev machine, showing up in an
  unrelated freshly-wiped install's Canada checklist. Offline packs were never affected by this;
  only the catalog seed was.
- Species-matching suggestions could come back inconsistent between machines for the same photo
  (confirmed live with a Cedar Waxwing scoring a confident #1 match on one install and missing
  from the top 5 entirely on another): quantized model inference isn't guaranteed bit-identical
  across CPU architectures, and two separate spots in the matching pipeline were sensitive enough
  to that tiny variance to flip results: the subject-detection step could fall on either side of
  its confidence threshold and skip cropping to the animal entirely, and the suggestion list could
  drop a genuinely close alternative based on its rank position rather than how close its actual
  score was to the top pick.

## [0.5.4] - 2026-09-23

### Changed

- The species-matching model (used for import suggestions and Gallery content search) now
  unloads from memory after 15 minutes of inactivity instead of staying resident for the entire
  life of the server process: meaningful on a self-hosted install that isn't always actively
  matching photos. Reloads automatically, with no user action needed, the next time it's used.

### Fixed

- The Species catalog updates section in Settings now shows the same loading spinner used
  everywhere else in the app while checking for or applying an update, instead of plain text.
- Fixed a crash ("duplicate key value violates unique constraint
  species_reference_photos_species_id_photo_url_key") applying a species catalog update on any
  install with reference photos that arrived via a downloaded offline pack rather than the
  original catalog seed: which, after normal use, is most of them.

## [0.5.3] - 2026-09-23

### Changed

- The first-run setup screen's taxon-group picker now matches Offline Packs' own picker exactly
  (including the Marine Invertebrates/Reptiles & Amphibians groupings), instead of a simplified
  version that looked like a different feature.
- Settings' "species-matching model isn't downloaded" notice now links straight to Offline Data
  instead of vaguely pointing at a "section below" that isn't even on the same page.

### Fixed

- The first-run setup screen's in-progress download card no longer uses mismatched colors that
  made the progress bar nearly invisible against its own background.
- Opening the Getting Started guide from first-run setup and then going back no longer drops you
  on Collection with a misleading "Settings" label: it now returns you to setup.
- Applying a downloaded pack no longer copies reference photos one file at a time: file copies
  now run concurrently, and a further fix ensures a species' photo path is never recorded as
  ready before the actual file has finished copying.
- Fixed the same "thousands of one-at-a-time database writes" problem in gap-finder hotspot data
  that the previous release fixed for the rest of a pack's checklist: this was the remaining
  cause of a pack still taking many minutes to apply even after that fix.
- A one-time cleanup script removes leftover stale `collector_shells`/`crocodylia` entries from
  the published offline-pack catalog (merged into other taxon groups a while back, but never
  actually removed from the index).
- Applying a pack no longer risks leaving a checklist half-written if the server restarts
  mid-apply (a redeploy, a container running out of memory): a pack's checklist now either
  fully applies or leaves nothing behind to retry, instead of silently committing whatever had
  finished at the moment of interruption.

## [0.5.2] - 2026-09-23

### Added

- The first-run setup screen's region-download step now lets you narrow to specific taxon groups
  (birds, mammals, reptiles, etc.) instead of always fetching every group for your chosen
  country/countries.

### Fixed

- Collection's "couldn't load this view" error now shows as a proper styled message with a Retry
  button instead of a single plain, oddly-formatted sentence.
- The first-run setup screen's offline-map download step now shows the same spinner used
  everywhere else in the app instead of plain "Downloading…" text.

## [0.5.1] - 2026-09-22

### Added

- Collection page: a "found in year X" filter, using every calendar year you've actually
  captured a species in (not just the year you first found it): useful for a "big year" style
  check.
- Offline Packs: a Cancel button while a download is in progress, instead of only being able to
  wait it out.

### Changed

- Empty states across Gallery, Trash, Albums, API Keys, the iNaturalist tabs, and species detail
  now match the rest of the app's styled icon + message pattern instead of a single plain
  sentence.
- Settings now shows your library's data directory (useful on Docker/self-hosted to confirm which
  volume is actually mounted) and, if an in-app update install fails, points you at a manual
  download plus the exact steps macOS/Windows need to approve it.
- Desktop's in-app auto-update now covers Windows and Linux (AppImage) as well as macOS, instead
  of only prompting Mac users to update in-app.

### Fixed

- Applying a large offline pack (e.g. a big country) no longer sits for a long time with the
  progress bar barely moving: writes are batched instead of one at a time.
- A downloaded offline pack no longer disappears from the Offline Packs page if it briefly drops
  out of the published catalog.
- Collection's "Most likely this month" sort/filter now actually reflects the current month:
  it silently stopped returning any signal from April onward.
- Species enrichment no longer permanently records "no photo found" for a species when
  iNaturalist was just temporarily rate-limiting requests.
- The catalog update (Settings > Species catalog updates) no longer fails once the bundled
  reference-photo/text embeddings push it past a size limit.
- Reassigning or moving a photo's species no longer leaves an empty, orphaned folder behind on
  disk.

## [0.5.0] - 2026-09-18

### Added

- Offline packs now offer a "small" download variant that skips reference-photo galleries
  (checklist and auto-suggest embeddings are still included) for a much smaller download:
  gallery photos still fetch on demand once you're online.
- Species auto-suggest now stores an embedding for every gallery photo, not just a species' one
  main reference photo, so a real photo taken from a different angle or pose can still match
  confidently.
- Import: species suggestions can now be assigned entirely from the keyboard: Enter accepts the
  highlighted suggestion and moves to the next photo, arrow keys pick a different suggestion
  first, and Up undoes the previous photo's pick if you hit Enter on the wrong one.
- Setting one of your photos as a species' featured image now centers the default crop on the
  actual animal (using the same object-detection model species auto-suggest uses) instead of a
  plain center crop.

### Changed

- Species auto-suggest accuracy: photos are now cropped to the detected subject before matching
  (with a tiled fallback pass for small or distant subjects), blended with a zero-shot text
  signal, and gated by a data-derived confidence margin instead of a flat score cutoff: plus
  low-relevance trailing suggestions and species with no displayable photo no longer show up in
  the list.
- Collection's "Hide rarity labels" toggle is now "Hide labels" and also hides Endemic, Vagrant,
  Ghost, Lost, and Rediscovered badges, not just the rarity tier ones.
- Albums and Trips' empty states and Albums' card badges now match the rest of the app's visual
  style instead of being a single plain sentence.
- Settings is now organized into a left-hand sidebar (General, Account, Species & Import,
  Library, Storage, Server, Integrations, Offline Data) instead of one long scrolling page.
- Account/logout moved off the main nav bar into a small account-icon menu, matching how API
  keys were already moved into Settings for the same reason.
- The Offline Packs country picker and the import flow's region picker now share one component
  instead of two independently-built ones.
- First launch now walks through an explicit setup: choose whether to download the offline map
  (with its real size shown), then pick at least one region to build your checklist for: no
  more landing on an empty Collection page not knowing where to start.
- Desktop's "Enable IP switching" is now "Automatic URL Switching": it compares against your
  actual current Wi-Fi network before preferring the local address, supports multiple external
  addresses tried in your own chosen order (drag to reorder), and each one is tested live with a
  green check the moment you add it instead of just being saved blind. A "Use current connection"
  button fills in your local address and Wi-Fi name for you. Lives in Settings > Server.

### Fixed

- A suggested species' photo viewer (during import) now actually steps through that species'
  other reference photos with its arrow buttons/keys instead of doing nothing.
- The pack-update "Updating…" banner and per-pack update list now reflect the real in-progress
  download instead of resetting on navigation.
- Species suggestions and gallery semantic search now work offline from first launch on both
  desktop and Docker/self-hosted: the underlying model is bundled at build time instead of
  quietly downloading itself (~307MB) the first time either feature was actually used.
- Docker/self-hosted deployments now bundle the species/region catalog into the image and
  restore it automatically on first start, instead of leaving the Offline Packs map and
  checklists blank until someone knew to click Settings > Species catalog updates.
- The catalog-update check and download no longer hang forever if the server's network can't
  reach GitHub: they now time out and show a real error instead of a permanently stuck
  "Updating..." message.
- Fixed a crash restoring the catalog on a genuinely fresh database (a foreign key violation on
  the self-referencing regions table, hit only on a truly empty install).
- Docker/self-hosted's "a newer version is available" notice no longer links to a dead Settings
  page (that update UI only exists on desktop): it now links out to the release notes instead.
- The species catalog update now runs as a real background job instead of one long request:
  navigating away from Settings and back no longer strands it on "Updating..." forever with no
  way to tell whether it actually finished.
- Offline pack downloads no longer hang indefinitely if the connection to the pack host stalls.
- Applying a large pack (a country with hundreds of thousands of hotspot clusters, e.g. Canada)
  could take an hour or more with zero visible progress: one database round-trip per cluster
  is now a handful of batched ones instead.

## [0.4.0] - 2026-09-07

### Added

- Albums: create, rename, and delete albums; add photos to them from the gallery; share an album
  publicly via a link, no account required to view.
- API keys: generate scoped, revocable keys in Settings for programmatic access to your library.
- A target/wishlist list: mark a species you haven't found yet as one you're after, separate from
  collected/seen, and filter the collection view down to just your targets.
- Hotspot clusters and weekly sighting frequency per region/species: species detail now shows
  roughly where within a region a species is actually found (not just the province-wide tier) and
  a week-by-week chart of when it's typically recorded.
- iNaturalist sync: connect an account, push a confirmed capture as an observation, and pull its
  GPS back onto the matching photo.
- Central America is now its own continent grouping on the Offline Packs map, instead of being
  folded into North America.
- Desktop: an "Enable IP switching" option when connecting to a self-hosted server: store both a
  local-network address and an external (nginx-forwarded) one, and the app tries the local address
  first at every launch, falling back to the external one automatically when you're away from home.
- Species suggestions on import: uploading a photo now suggests likely species (learned from your
  own past photos and reference photos), narrowed to what's actually plausible for the region and
  season you're importing into. Marked experimental, with an off switch in Settings. A single
  certain match shows as "100% Match" and hides the rest.
- Near-duplicate detection: re-importing an edited or re-exported copy of a photo you already have
  (not just a byte-identical file) is now caught and flagged before import.

### Changed

- Import rows: picking a species now checks that row's box for import automatically; you can
  remove a row you added by mistake; you can click a photo's suggestion card to see a bigger
  version of the reference photo, and click back on an assigned species to reconsider it.
- The exact-duplicate warning now reads "Looks like you've already imported this photo before, do
  you want to import it anyway?" and, when there's a certain species match, hides the other
  (much less likely) suggestions entirely.
- Offline Packs' country picker is now pill-based: pick a continent to reveal its countries as
  unselected pills, with an explicit "Select all" (now also "Deselect all"), and a fully-downloaded
  country now shows as a solid green pill instead of a small dot.
- Offline update banners (app version + pack updates) are consolidated into one, and go quiet
  while offline instead of failing silently.
- Build a Trip now works like the rest of the app's import flow: drop in a batch of photos first,
  then assign each one to a species (individually or via multi-select), instead of picking one
  species at a time before you can upload anything.
- macOS window chrome now uses the OS's own native traffic lights, and the entire top of the
  window is draggable (not just the corner).

### Fixed

- A broken or missing gallery photo (species detail page) no longer breaks the photo viewer's
  back/forward navigation: it now shows a placeholder for just that one photo instead.
- Species reference photos that pointed at a file that didn't actually exist (a few hundred,
  found via an audit) are repaired; the app also now quietly re-fetches a reference photo from
  its original source the first time it notices the cached copy is missing, instead of leaving
  the page permanently blank.
- Offload confirmation for a pack now shows a real size estimate instead of "0 species, freeing
  0KB" when the pack predates per-species tracking.
- Clicking a country on the Offline Packs map now actually highlights it (a MapLibre id-typing
  issue silently broke this).
- Dozens of overseas territories (French Guiana, Hong Kong, Galápagos, and many more) no longer
  show up as their own fake "country" in the Offline Packs picker: they were duplicated data,
  now cleaned up.
- Species incorrectly flagged as vagrant in a region purely because GBIF's own record density was
  thin there (not because they're actually rare) are being corrected, cross-checked against real
  range data (GBIF's curated distributions, FishBase's country-status records) rather than raw
  occurrence counts alone.
- France's and Netherlands' overseas territories (Guadeloupe, Guyane, Martinique, Réunion,
  Mayotte, Bonaire/Saba/St. Eustatius) were missing their own real species data in the checklist
  recompute: GBIF tags their records with the territory's own country code, not the parent
  country's, so a country-level download never saw them.
- Swept all user-visible text for stray em dashes.

## [0.2.2] - 2026-08-20

Baseline entry: changelog tracking starts here; earlier history lives in git log and prior
release notes only.
