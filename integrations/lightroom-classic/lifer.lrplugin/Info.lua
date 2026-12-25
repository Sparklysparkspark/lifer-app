-- Stamped at install for the build that installs it (stampPlugin); the repo copy is Lifer's.
local APP = "Lifer"
local SPECIES_ONLY = true

return {
  LrSdkVersion = 6.0,
  LrSdkMinimumVersion = 6.0,
  LrToolkitIdentifier = "app.lifer.lightroom-classic",
  LrPluginName = APP,
  LrPluginInfoProvider = "PluginInfo.lua",
  LrInitPlugin = "InitPlugin.lua",
  LrExportServiceProvider = { title = APP, file = "PublishServiceProvider.lua" },
  LrLibraryMenuItems = {
    {
      title = SPECIES_ONLY and ("Identify species with " .. APP .. "...") or ("Identify with " .. APP .. "..."),
      file = "Identify.lua",
      enabledWhen = "photosSelected",
    },
    {
      title = SPECIES_ONLY and ("Tag selection with a " .. APP .. " species...") or ("Tag selection with " .. APP .. "..."),
      file = "TagSelection.lua",
      enabledWhen = "photosSelected",
    },
    { title = "Send selection to " .. APP .. "...", file = "SendSelection.lua", enabledWhen = "photosSelected" },
    { title = "Connect to " .. APP .. "...", file = "Connect.lua" },
  },
  -- File > Plug-in Extras, so the Library menu keeps its four items.
  LrExportMenuItems = {
    { title = "Sync with " .. APP .. " now", file = "SyncNow.lua" },
  },
  VERSION = { major = 1, minor = 3, revision = 3 },
}
