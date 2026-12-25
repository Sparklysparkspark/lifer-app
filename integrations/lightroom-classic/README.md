# Lifer for Lightroom Classic (developer notes)

The plugin lives in `lifer.lrplugin` (Lua, Lightroom Classic SDK 6.0). The user guide is
`docs/docs/guides/lightroom.md`.

One plugin serves Lifer and Beaver: `Info.lua` and `AppName.lua` are stamped for the build that installs
it (`apps/api/src/integrations/lightroom/stamp.ts`), so the menu titles name the app, and Beaver's Identify
and Tag selection titles drop "species". The repo copy is Lifer's. Besides the three commands it has the
publish service (`PublishServiceProvider.lua`) and Keep in step (`SyncApply.lua`, run by `InitPlugin.lua`
every two minutes and by **Sync with Lifer now**).

## Tests

The pure modules (`Json.lua`, `Keywords.lua`, `Suggestions.lua`) run outside Lightroom:

```sh
cd lifer.lrplugin && lua tests/keywords_test.lua
```

Any Lua 5.1 or later works. It prints `ok` or stops at the first failed assert. Everything that
calls the SDK (dialogs, export, keywords, HTTP) can only be checked inside Lightroom, below.

## Manual checks: Identify species with Lifer

Lightroom Classic isn't scriptable, so run these by hand after changing `Identify.lua`, `Picker.lua`,
`Keywords.lua`, `Suggestions.lua` or `LiferApi.lua`. Use a test catalog, not your own.

Setup: File > Plug-in Manager > Add `lifer.lrplugin`, then Library > Plug-in Extras > Connect to Lifer.

1. **Menu.** With nothing selected, Identify species with Lifer is greyed out; select a photo and it's enabled.
2. **Not connected.** Remove the app in Lifer's Settings > Connected apps (or forget the key). Identify
   says Lifer no longer accepts the connection and offers Connect to Lifer..., which opens the Connect dialog.
3. **Lifer closed.** Quit Lifer and identify: "Lifer didn't answer at ...", with Connect to Lifer...
4. **Model missing.** On a Lifer without the species-matching model: one message saying to download it
   in Settings, not one per photo.
5. **Desktop, original on disk.** A JPEG and a RAW with GPS: rows show "Name NN%", plus
   "(new for your life list)" for a species you haven't photographed. Confident rows are ticked.
6. **Fallback render.** A photo whose original is offline but has a smart preview, a HEIC or PSD, and
   any photo with Lifer on a server address: still identified (Lightroom renders a JPEG). No
   `lifer-identify-*` folder is left in the temp folder afterwards.
7. **No GPS in the file.** Add a location in Lightroom's Map module to a photo without GPS: the answer
   should be ranked for that region (compare with the same photo without a location).
8. **Unsure.** A distant or partial animal: "Probably a <genus>", unticked.
9. **No wildlife.** A landscape: "No wildlife found", unticked.
10. **Search.** Click Search..., type part of a common or scientific name from your life list, choose
    it: it appears in that row's list, selected and ticked. Type an exact scientific name not on your
    life list: it's found by name.
11. **Video and failures.** A video in the selection shows "Couldn't identify: Videos aren't identified."
    and has no Apply box. The other photos still work.
12. **Cancel.** Start 30+ photos and cancel in the progress bar: the dialog lists the ones done.
13. **Batch.** Select more than 50: the "Apply N confident matches automatically?" question appears.
    Apply automatically lists only the rest; Review all lists everything; Cancel stops. Over 200 left
    to review: the header says how many aren't listed.
14. **Keyword placement.**
    - Empty keyword list: Species > Bald Eagle, synonym Haliaeetus leucocephalus (Keyword List >
      Edit Keyword). With File > Plug-in Manager > Lifer set to Flat: Bald Eagle at the top.
    - With Animals > Birds > Raptors > White-tailed Eagle (synonym Haliaeetus albicilla): a Bald Eagle
      goes into Raptors.
    - With Species > Ardea herodias and Species > Alces alces: a new species is added by its scientific
      name under Species, the common name as synonym.
    - A species that already has a keyword gets that keyword, not a new one.
    - Edit > Undo after applying removes the keywords in one step.
15. **Lifer agrees.** Identify a photo Lifer already has as a suggestion (Review page): after Apply,
    Lifer shows the chosen species, confirmed. A photo you confirmed in Lifer as another species stays
    as it is, and the closing message says so. Photos Lifer doesn't have are not imported.
16. **Old pairing.** With a key paired before the identify scope (userdata.read and imports.write
    only): identifying works; the closing message asks to connect again so Lifer can take the species.
17. **Tag selection still works.** Tag selection with a Lifer species, including the rating checkbox.
18. **Players (Sports).** With Sports on and a photo the app holds with named players: Identify lists them
    ticked beside the species and Apply writes them under the Players keyword. With Sports on and Wildlife
    off the dialog asks only about players. With Sports off the answer is unchanged.
19. **Keep in step.** With it on in the app, tag a photo in the app: within two minutes (or on File >
    Plug-in Extras > Sync with Lifer now) the keyword is in Lightroom, and Edit > Undo removes the page.
    A change of more than 500 keyword removals asks Take them off or Keep them and holds syncing until
    chosen in the app.
20. **Publish service.** Publish a photo, then a virtual copy: each shows in the app as a version.
    Republish replaces the file; removing it from the service moves the version to the app's Trash.
