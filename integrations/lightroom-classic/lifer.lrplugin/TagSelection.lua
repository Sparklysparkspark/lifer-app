local LrApplication = import "LrApplication"
local LrDialogs = import "LrDialogs"
local LrProgressScope = import "LrProgressScope"
local LrTasks = import "LrTasks"
local ConnectDialog = require "ConnectDialog"
local LiferApi = require "LiferApi"
local Keywords = require "Keywords"
local Picker = require "Picker"

-- Finds or makes a keyword path like { "Species", "Ardea herodias" }.
local function keywordAt(catalog, names)
  local parent
  for _, name in ipairs(names) do
    parent = catalog:createKeyword(name, {}, true, parent, true)
  end
  return parent
end

LrTasks.startAsyncTask(function()
  if not ConnectDialog.ensure() then return end
  local app = LiferApi.appName()
  local list, err = LiferApi.species()
  if not list then LrDialogs.message("Couldn't reach " .. app, err, "warning"); return end
  if #list == 0 then LrDialogs.message("Nothing to tag yet", app .. " has no species marked or photographed yet.", "info"); return end
  local choice = Picker.choose(list, { title = LiferApi.menuTitle("TagSelection.lua"), actionVerb = "Tag", withRating = true })
  if not choice or not choice.species then return end

  local layout = LiferApi.prefs().layout
  local catalog = LrApplication.activeCatalog()
  local photos = catalog:getTargetPhotos()
  local progress = LrProgressScope { title = "Tagging with " .. choice.species.scientificName }
  local ok, result = LrTasks.pcall(catalog.withWriteAccessDo, catalog, "Tag with " .. app .. " species", function()
    local wanted = { Keywords.forSpecies(choice.species, layout) }
    for _, status in ipairs(Keywords.statuses(choice.species, layout)) do wanted[#wanted + 1] = status end
    local keywords = {}
    for _, names in ipairs(wanted) do keywords[#keywords + 1] = keywordAt(catalog, names) end
    for i, photo in ipairs(photos) do
      for _, keyword in ipairs(keywords) do photo:addKeyword(keyword) end
      if choice.copyRating and choice.species.bestRating and not photo:getRawMetadata("rating") then
        photo:setRawMetadata("rating", choice.species.bestRating)
      end
      progress:setPortionComplete(i, #photos)
    end
  end, { timeout = 60 })
  progress:done()
  if result == "aborted" then
    LrDialogs.message("Lightroom was busy", "Nothing was tagged. Try again.", "warning")
  elseif not ok then
    LrDialogs.message("Couldn't tag the photos", tostring(result), "warning")
  end
end)
