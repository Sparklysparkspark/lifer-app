local LrApplication = import "LrApplication"
local LrDate = import "LrDate"
local LrDialogs = import "LrDialogs"
local LrProgressScope = import "LrProgressScope"
local LrTasks = import "LrTasks"
local ConnectDialog = require "ConnectDialog"
local LiferApi = require "LiferApi"
local Keywords = require "Keywords"
local Picker = require "Picker"

-- The route takes this many photos at a time.
local SEND_BATCH = 5000

-- Finds or makes a keyword path like { "Species", "Ardea herodias" }.
local function keywordAt(catalog, names)
  local parent
  for _, name in ipairs(names) do
    parent = catalog:createKeyword(name, {}, true, parent, true)
  end
  return parent
end

-- Every page of the user's events or tags.
local function vocabulary(kind)
  local out, cursor = {}, nil
  repeat
    local route = "/api/userdata/v1/vocabulary?kind=" .. kind .. "&limit=500"
    if cursor then route = route .. "&cursor=" .. cursor end
    local page, err = LiferApi.call("GET", route, nil, true)
    if not page then return nil, err end
    for _, item in ipairs(page.items or {}) do out[#out + 1] = item end
    cursor = page.nextCursor
  until cursor == nil
  return out
end

-- Species (when Wildlife is on), events and tags for the picker, or nil and a sentence.
local function entriesFor(modes)
  local entries, wildlife, others = {}, false, false
  for _, m in ipairs(modes) do
    if m == "wildlife" then wildlife = true else others = true end
  end
  if wildlife then
    local list, err = LiferApi.species()
    if not list then return nil, err end
    for _, s in ipairs(list) do
      entries[#entries + 1] = { kind = "species", name = s.commonName or s.scientificName, alt = s.scientificName, species = s }
    end
  end
  local events, err = vocabulary("event")
  if not events then return nil, err end
  for _, e in ipairs(events) do entries[#entries + 1] = { kind = "event", name = e.name, id = e.id, year = e.year } end
  local tags, tagErr = vocabulary("tag")
  if not tags then return nil, tagErr end
  for _, t in ipairs(tags) do
    local kind = t.facet == "Team" and "team" or t.facet == "Player" and "player" or "tag"
    entries[#entries + 1] = {
      kind = kind, name = t.value, facet = t.facet, number = t.number,
      tag = t.facet and (t.facet .. "|" .. t.value) or t.value,
    }
  end
  return entries, nil, wildlife, others
end

-- Tells the app the tag or event for the photos it holds. Returns how many it doesn't hold, or nil
-- and a sentence, and the error's code.
local function tellApp(files, entry)
  local notHeld = 0
  for first = 1, #files, SEND_BATCH do
    local body = { photos = {} }
    for i = first, math.min(first + SEND_BATCH - 1, #files) do body.photos[#body.photos + 1] = files[i] end
    if entry.kind == "event" then
      body.event = entry.id and { id = entry.id } or { name = entry.name }
    else
      body.tag = entry.tag
    end
    local answer, err, _, code = LiferApi.call("POST", "/api/userdata/v1/photos/keywords", body, true)
    if not answer then return nil, err, code end
    notHeld = notHeld + (answer.notHeld or 0)
  end
  return notHeld
end

-- Each file once (a virtual copy shares its master's), with its capture time for a moved file.
local function filesOf(catalog, photos)
  local meta = catalog:batchGetRawMetadata(photos, { "path", "dateTimeOriginal" })
  local files, seen = {}, {}
  for _, photo in ipairs(photos) do
    local m = meta[photo] or {}
    if m.path and not seen[m.path] then
      seen[m.path] = true
      local takenAt = m.dateTimeOriginal and LrDate.timeToUserFormat(m.dateTimeOriginal, "%Y-%m-%dT%H:%M:%S") or nil
      files[#files + 1] = { path = m.path, takenAt = takenAt }
    end
  end
  return files
end

LrTasks.startAsyncTask(function()
  if not ConnectDialog.ensure() then return end
  local app = LiferApi.appName()
  local answer = LiferApi.call("GET", "/api/userdata/v1/modes", nil, true)
  -- An older app has no modes route: it is Wildlife only.
  local modes = answer and answer.modes or { "wildlife" }
  local wildlifeOnly = #modes == 1 and modes[1] == "wildlife"

  local choice, entry
  if wildlifeOnly then
    local list, err = LiferApi.species()
    if not list then LrDialogs.message("Couldn't reach " .. app, err, "warning"); return end
    if #list == 0 then LrDialogs.message("Nothing to tag yet", app .. " has no species marked or photographed yet.", "info"); return end
    choice = Picker.choose(list, { title = LiferApi.menuTitle("TagSelection.lua"), actionVerb = "Tag", withRating = true })
    if not choice or not choice.species then return end
    entry = { kind = "species", name = choice.species.scientificName, species = choice.species }
  else
    local entries, err, wildlife, others = entriesFor(modes)
    if not entries then LrDialogs.message("Couldn't reach " .. app, err, "warning"); return end
    choice = Picker.chooseAny(entries, {
      title = LiferApi.menuTitle("TagSelection.lua"), actionVerb = "Tag", withRating = wildlife, events = others,
    })
    if not choice then return end
    entry = choice.entry
  end

  local prefs = LiferApi.prefs()
  local layout, roots = prefs.layout, prefs.roots
  local catalog = LrApplication.activeCatalog()
  local photos = catalog:getTargetPhotos()
  local files = entry.kind ~= "species" and filesOf(catalog, photos) or nil
  local progress = LrProgressScope { title = "Tagging with " .. entry.name }
  local ok, result = LrTasks.pcall(catalog.withWriteAccessDo, catalog, "Tag with " .. app .. " " .. entry.kind, function()
    local wanted
    if entry.kind == "species" then
      wanted = { Keywords.forSpecies(entry.species, layout, roots) }
      for _, status in ipairs(Keywords.statuses(entry.species, layout)) do wanted[#wanted + 1] = status end
    elseif entry.kind == "event" then
      wanted = { Keywords.forEvent(entry.name, layout, roots) }
    else
      wanted = { Keywords.forTag(entry.tag, layout, roots) }
    end
    local keywords = {}
    for _, names in ipairs(wanted) do keywords[#keywords + 1] = keywordAt(catalog, names) end
    for i, photo in ipairs(photos) do
      for _, keyword in ipairs(keywords) do photo:addKeyword(keyword) end
      if entry.species and choice.copyRating and entry.species.bestRating and not photo:getRawMetadata("rating") then
        photo:setRawMetadata("rating", entry.species.bestRating)
      end
      progress:setPortionComplete(i, #photos)
    end
  end, { timeout = 60 })
  progress:done()
  if result == "aborted" then
    LrDialogs.message("Lightroom was busy", "Nothing was tagged. Try again.", "warning")
    return
  elseif not ok then
    LrDialogs.message("Couldn't tag the photos", tostring(result), "warning")
    return
  end
  -- Species keywords stay Lightroom's alone, as before: Identify is how the app learns a species.
  if not files or #files == 0 then return end

  local notHeld, err, code = tellApp(files, entry)
  if not notHeld then
    if code == "missing_scope" then
      local again = "Connect to " .. app .. " again so " .. app .. " can tag its copies too. The keywords are in Lightroom."
      if LrDialogs.confirm("Tagged in Lightroom only", again, LiferApi.menuTitle("Connect.lua") .. "...") == "ok" then ConnectDialog.show() end
    else
      LrDialogs.message("Tagged in Lightroom only", err, "warning")
    end
  elseif notHeld > 0 then
    LrDialogs.message("Tagged", (notHeld == 1 and "1 photo isn't" or (notHeld .. " photos aren't")) .. " in " .. app .. " yet.", "info")
  end
end)
