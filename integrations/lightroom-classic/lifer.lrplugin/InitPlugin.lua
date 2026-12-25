-- Keep in step: once Lightroom has loaded the plugin, a round every two minutes brings the app's
-- changes into this catalogue. A round does nothing until the plugin is connected and the app
-- keeps this catalogue in step.
local LrTasks = import "LrTasks"
local SyncApply = require "SyncApply"

local EVERY_SECONDS = 120

LrTasks.startAsyncTask(function()
  -- Let Lightroom finish opening the catalogue first.
  LrTasks.sleep(30)
  while _PLUGIN.enabled do
    LrTasks.pcall(SyncApply.round, false)
    LrTasks.sleep(EVERY_SECONDS)
  end
end)
