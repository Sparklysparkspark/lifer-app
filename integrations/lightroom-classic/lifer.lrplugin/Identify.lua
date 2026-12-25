-- Library > Plug-in Extras > Identify species with Lifer: Lifer ranks the species in each selected photo, the
-- person checks the answers, and the chosen species become keywords in their own keyword tree. Lifer
-- is told the species of photos it already has; nothing is imported. With Sports on, the players the app has
-- named in a photo it holds come too, as Players keywords (names only).
local LrApplication = import "LrApplication"
local LrBinding = import "LrBinding"
local LrDate = import "LrDate"
local LrDialogs = import "LrDialogs"
local LrExportSession = import "LrExportSession"
local LrFileUtils = import "LrFileUtils"
local LrFunctionContext = import "LrFunctionContext"
local LrPathUtils = import "LrPathUtils"
local LrProgressScope = import "LrProgressScope"
local LrTasks = import "LrTasks"
local LrView = import "LrView"
local ConnectDialog = require "ConnectDialog"
local Keywords = require "Keywords"
local LiferApi = require "LiferApi"
local Picker = require "Picker"
local Suggestions = require "Suggestions"

-- Lifer's matching runs one photo at a time per model, so a few at once keeps it busy without a queue.
local WORKERS = 3
local AUTO_APPLY_ABOVE = 50
-- A dialog of hundreds of rows with thumbnails is slow to open and to read.
local MAX_ROWS = 200
local CONFIRM_BATCH = 500
local RENDER_EDGE = 1600

local function offerConnect(message)
  if LrDialogs.confirm("Couldn't reach " .. LiferApi.appName(), message, LiferApi.menuTitle("Connect.lua") .. "...") == "ok" then ConnectDialog.show() end
end

local function present(text)
  return text ~= nil and text ~= "" and text or nil
end

-- What Lightroom knows that helps: where (GPS, else its location fields), when, and the keywords.
local function hintsFor(meta, named)
  local hints = {}
  if meta.gps and meta.gps.latitude and meta.gps.longitude then
    hints.lat, hints.lon = meta.gps.latitude, meta.gps.longitude
  end
  -- Lightroom's capture time is the camera's clock, as Lifer ranks with it.
  if meta.dateTimeOriginal then hints.takenAt = LrDate.timeToUserFormat(meta.dateTimeOriginal, "%Y-%m-%dT%H:%M:%S") end
  local code = present(named.isoCountryCode)
  if code and code:match("^%a%a%a?$") then hints.isoCountryCode = code end
  hints.country = present(named.country)
  hints.state = present(named.stateProvince)
  local keywords = Suggestions.keywordList(named.keywordTags)
  if #keywords > 0 then hints.keywords = keywords end
  return hints
end

-- A small sRGB JPEG of the photo as developed, for a Lifer that can't read the original.
local function render(photo, folder)
  local session = LrExportSession {
    photosToExport = { photo },
    exportSettings = {
      LR_export_destinationType = "specificFolder",
      LR_export_destinationPathPrefix = folder,
      LR_export_useSubfolder = false,
      LR_collisionHandling = "rename",
      LR_format = "JPEG",
      LR_jpeg_quality = 0.85,
      LR_export_colorSpace = "sRGB",
      LR_size_doConstrain = true,
      LR_size_resizeType = "wh",
      LR_size_maxWidth = RENDER_EDGE,
      LR_size_maxHeight = RENDER_EDGE,
      LR_size_units = "pixels",
      LR_size_doNotEnlarge = true,
      LR_embeddedMetadataOption = "all",
      LR_removeLocationMetadata = false,
      LR_minimizeEmbeddedMetadata = false,
      LR_reimportExportedPhoto = false,
      LR_outputSharpeningOn = false,
    },
  }
  for _, rendition in session:renditions() do
    local ok, pathOrMessage = rendition:waitForRender()
    if ok then return pathOrMessage end
    return nil, pathOrMessage
  end
  return nil, "Lightroom couldn't render this photo."
end

-- The desktop app reads the original where it is; otherwise (a server, a file it can't see or read)
-- Lightroom renders a JPEG to send.
local function identifyOne(row, folder, desktop)
  if row.meta.isVideo then return nil, "Videos aren't identified." end
  local path = row.meta.path
  if desktop and path and LrFileUtils.exists(path) == "file" then
    local answer, err, status, code = LiferApi.identifyPath(path, row.hints)
    local fallBack = status == 404 or status == 415 or code == "path_not_allowed"
    if not fallBack then return answer, err, status, code end
  end
  local jpeg, why = render(row.photo, folder)
  if not jpeg then return nil, why or "Lightroom couldn't render this photo." end
  local answer, err, status, code = LiferApi.identifyUpload(jpeg, row.hints, path)
  LrFileUtils.delete(jpeg)
  return answer, err, status, code
end

-- Runs every row through Lifer, a few at a time. Returns a reason to stop the whole run, if any.
local function identifyAll(rows, progress)
  local folder = LrPathUtils.child(LrPathUtils.getStandardFilePath("temp"), "lifer-identify-" .. os.time())
  LrFileUtils.createAllDirectories(folder)
  local desktop = LiferApi.isDesktop()
  local nextIndex, done, active, stop = 1, 0, 0, nil
  local function worker()
    while not stop and not progress:isCanceled() and nextIndex <= #rows do
      local row = rows[nextIndex]
      nextIndex = nextIndex + 1
      local ok, answer, err, status, code = LrTasks.pcall(identifyOne, row, folder, desktop)
      if not ok then
        row.error = tostring(answer)
      elseif answer then
        row.answer = answer
      elseif status == 0 or status == 401 then
        stop = { message = err, connect = true }
      elseif code == "missing_scope" then
        stop = { message = "Connect to " .. LiferApi.appName() .. " again to allow identifying.", connect = true }
      elseif code == "models_not_ready" then
        stop = { message = err }
      else
        row.error = err
      end
      done = done + 1
      progress:setPortionComplete(done, #rows)
      progress:setCaption(done .. " of " .. #rows)
    end
    active = active - 1
  end
  for _ = 1, math.min(WORKERS, #rows) do
    active = active + 1
    LrTasks.startAsyncTask(worker)
  end
  while active > 0 do LrTasks.sleep(0.2) end
  LrFileUtils.delete(folder)
  return stop
end

-- Every keyword in the catalog as a path from the top, with its synonyms.
local function keywordEntries(catalog)
  local entries = {}
  local function walk(keywords, parent)
    for _, keyword in ipairs(keywords) do
      local path = {}
      for i, name in ipairs(parent) do path[i] = name end
      path[#path + 1] = keyword:getName()
      entries[#entries + 1] = { path = path, synonyms = keyword:getSynonyms() or {} }
      walk(keyword:getChildren(), path)
    end
  end
  walk(catalog:getKeywords(), {})
  return entries
end

-- One row per photo: the thumbnail, Lifer's answer, alternatives with Search..., and Apply.
local function reviewRows(context, rows, searchList, wildlife)
  local f = LrView.osFactory()
  local props = LrBinding.makePropertyTable(context)
  local views = { spacing = f:control_spacing() }
  for i, row in ipairs(rows) do
    local headline, ticked = "Couldn't identify: " .. tostring(row.error), false
    local items = {}
    if row.answer then
      headline, ticked = Suggestions.summary(row.answer)
      for _, species in ipairs(Suggestions.choices(row.answer)) do
        items[#items + 1] = { title = Suggestions.label(species), value = species }
      end
    end
    props["items" .. i] = items
    props["pick" .. i] = items[1] and items[1].value or nil
    props["apply" .. i] = ticked
    local named = row.answer and #Suggestions.players(row.answer) > 0
    props["players" .. i] = named
    -- Built in order, so a part left out leaves no hole in the list.
    local parts = {}
    if wildlife or not row.answer then
      parts[#parts + 1] = f:static_text { title = headline, width = 420, truncation = "middle" }
    end
    if wildlife and row.answer then
      parts[#parts + 1] = f:row {
        f:popup_menu { items = LrView.bind("items" .. i), value = LrView.bind("pick" .. i), width_in_chars = 28 },
        f:push_button {
          title = "Search...",
          action = function()
            LrTasks.startAsyncTask(function()
              local choice = Picker.choose(searchList(), { title = "Choose the species" })
              if not (choice and choice.species) then return end
              local picked = choice.species
              local updated = {}
              for _, item in ipairs(props["items" .. i]) do
                updated[#updated + 1] = item
                if item.value.speciesId == picked.speciesId then picked = item.value end
              end
              if picked == choice.species then updated[#updated + 1] = { title = Suggestions.label(picked), value = picked } end
              props["items" .. i] = updated
              props["pick" .. i] = picked
              props["apply" .. i] = true
            end)
          end,
        },
        f:checkbox { title = "Apply", value = LrView.bind("apply" .. i) },
      }
    end
    if named then
      parts[#parts + 1] = f:checkbox { title = Suggestions.playersLine(row.answer), value = LrView.bind("players" .. i), width = 420 }
    end
    local controls = f:column(parts)
    views[#views + 1] = f:row { f:catalog_photo { photo = row.photo, width = 72, height = 72 }, controls }
  end
  return props, f:column(views)
end

local function chosenSpecies(rows, props)
  local chosen = {}
  for i, row in ipairs(rows) do
    local species
    if row.auto then
      species = Suggestions.choices(row.answer)[1]
    elseif props and props["apply" .. i] then
      species = props["pick" .. i]
    end
    if species and species.speciesId then chosen[#chosen + 1] = { row = row, species = species } end
  end
  return chosen
end

-- Rows whose named players are to be written: applied automatically, or ticked in the dialog.
local function chosenPlayers(rows, props)
  local chosen = {}
  for i, row in ipairs(rows) do
    local tags = row.answer and Suggestions.players(row.answer) or {}
    if #tags > 0 and (row.auto or (props and props["players" .. i])) then chosen[#chosen + 1] = { row = row, tags = tags } end
  end
  return chosen
end

local function applyKeywords(catalog, chosen, known, players)
  local layout = Keywords.learnLayout(keywordEntries(catalog), known)
  local made = {}
  return catalog:withWriteAccessDo(LiferApi.menuTitle("Identify.lua"), function()
    -- Keywords made in this change can't be found again until it ends, so each path is made once.
    local function keywordAt(place)
      local parent, key
      for i, name in ipairs(place.path) do
        key = (key and key .. "\0" or "") .. name
        if not made[key] then
          made[key] = catalog:createKeyword(name, i == #place.path and place.synonyms or {}, true, parent, true)
        end
        parent = made[key]
      end
      return parent
    end
    for _, c in ipairs(chosen) do
      local keyword = keywordAt(Keywords.place(layout, c.species, LiferApi.prefs().layout))
      if keyword then c.row.photo:addKeyword(keyword) end
    end
    -- The app already holds these as Player tags, so nothing goes back to it.
    local prefs = LiferApi.prefs()
    for _, p in ipairs(players) do
      for _, tag in ipairs(p.tags) do
        local keyword = keywordAt({ path = Keywords.forTag(tag, prefs.layout, prefs.roots), synonyms = {} })
        if keyword then p.row.photo:addKeyword(keyword) end
      end
    end
  end, { timeout = 60 })
end

-- Lifer settles the species of the photos it has; returns counts for the closing note.
local function tellLifer(chosen)
  local counts = { same = 0, differs = 0 }
  for first = 1, #chosen, CONFIRM_BATCH do
    local photos = {}
    for i = first, math.min(first + CONFIRM_BATCH - 1, #chosen) do
      local c = chosen[i]
      if c.row.meta.path then
        photos[#photos + 1] = { path = c.row.meta.path, takenAt = c.row.hints.takenAt, speciesId = c.species.speciesId }
      end
    end
    if #photos > 0 then
      local answer, err, _, code = LiferApi.confirmSpecies(photos)
      if not answer then
        local app = LiferApi.appName()
        counts.problem = code == "missing_scope" and "Connect to " .. app .. " again so " .. app .. " can match these species too." or err
        return counts
      end
      for _, r in ipairs(answer.results or {}) do
        if r.status == "confirmed" or r.status == "changed" then counts.same = counts.same + 1 end
        if r.status == "differs" then counts.differs = counts.differs + 1 end
      end
    end
  end
  return counts
end

local function plural(n, one, many) return n .. " " .. (n == 1 and one or (many or one .. "s")) end

-- "Where were these taken?" for photos with no place of their own: one of the user's downloaded
-- countries, remembered for next time. Returns false when the user cancels.
local function askPlace(context, rows)
  local missing = 0
  for _, row in ipairs(rows) do
    if not Suggestions.hasPlace(row.hints) then missing = missing + 1 end
  end
  if missing == 0 then return true end
  local list = LiferApi.places()
  if not list or #list == 0 then return true end
  local f = LrView.osFactory()
  local prefs = LiferApi.prefs()
  local props = LrBinding.makePropertyTable(context)
  local items = { { title = "Not sure (all my countries)", value = "" } }
  local remembered = ""
  for _, place in ipairs(list) do
    items[#items + 1] = { title = place.name, value = place.id }
    if place.id == prefs.lastPlace then remembered = place.id end
  end
  props.place = remembered
  local answer = LrDialogs.presentModalDialog {
    title = "Where were these taken?",
    contents = f:column {
      bind_to_object = props,
      spacing = f:control_spacing(),
      f:static_text {
        title = plural(missing, "photo has", "photos have") .. " no location. " .. LiferApi.appName() .. " only suggests species found there.",
        width = 380, height_in_lines = 2,
      },
      f:popup_menu { items = items, value = LrView.bind "place", width_in_chars = 30 },
    },
    actionVerb = "Identify",
  }
  if answer ~= "ok" then return false end
  prefs.lastPlace = props.place
  if props.place == "" then return true end
  for _, row in ipairs(rows) do
    if not Suggestions.hasPlace(row.hints) then row.hints.regionId = props.place end
  end
  return true
end

LrTasks.startAsyncTask(function()
  LrFunctionContext.callWithContext("liferIdentify", function(context)
    local catalog = LrApplication.activeCatalog()
    local photos = catalog:getTargetPhotos()
    if #photos == 0 then return end
    if not ConnectDialog.ensure() then return end
    local app = LiferApi.appName()
    Suggestions.app = app
    -- An older app has no modes route: it is Wildlife only.
    local modesAnswer = LiferApi.call("GET", "/api/userdata/v1/modes", nil, true)
    local wildlife = true
    if modesAnswer and modesAnswer.modes then
      wildlife = false
      for _, m in ipairs(modesAnswer.modes) do
        if m == "wildlife" then wildlife = true end
      end
    end

    local meta = catalog:batchGetRawMetadata(photos, { "path", "gps", "dateTimeOriginal", "isVideo" })
    local named = catalog:batchGetFormattedMetadata(photos, { "isoCountryCode", "country", "stateProvince", "keywordTags" })
    local rows = {}
    for i, photo in ipairs(photos) do
      rows[i] = { photo = photo, meta = meta[photo] or {}, hints = hintsFor(meta[photo] or {}, named[photo] or {}) }
    end
    if not askPlace(context, rows) then return end

    local progress = LrProgressScope { title = "Identifying with " .. app, functionContext = context }
    progress:setCancelable(true)
    local stop = identifyAll(rows, progress)
    local cancelled = progress:isCanceled()
    progress:done()
    if stop then
      if stop.connect then return offerConnect(stop.message) end
      return LrDialogs.message(app .. " can't identify yet", stop.message, "warning")
    end
    -- A cancelled run still offers what it found.
    if cancelled then
      local finished = {}
      for _, row in ipairs(rows) do
        if row.answer or row.error then finished[#finished + 1] = row end
      end
      rows = finished
      if #rows == 0 then return end
    end
    -- Without Wildlife only the players are asked about.
    if not wildlife then
      local named = {}
      for _, row in ipairs(rows) do
        if row.answer and #Suggestions.players(row.answer) > 0 then named[#named + 1] = row end
      end
      if #named == 0 then
        return LrDialogs.message("No players named", app .. " hasn't named anyone in these photos yet.", "info")
      end
      rows = named
    end

    local confident = 0
    for _, row in ipairs(rows) do
      if row.answer and select(2, Suggestions.summary(row.answer)) then confident = confident + 1 end
    end
    local auto = false
    if #rows > AUTO_APPLY_ABOVE and confident > 0 then
      local answer = LrDialogs.confirm(
        "Apply " .. plural(confident, "confident match", "confident matches") .. " automatically?",
        "The other " .. plural(#rows - confident, "photo is", "photos are") .. " listed for you to check.",
        "Apply automatically", "Cancel", "Review all")
      if answer == "cancel" then return end
      auto = answer == "ok"
    end
    local listed = {}
    for _, row in ipairs(rows) do
      row.auto = auto and row.answer ~= nil and select(2, Suggestions.summary(row.answer))
      if not row.auto and #listed < MAX_ROWS then listed[#listed + 1] = row end
    end
    local hiddenCount = #rows - confident * (auto and 1 or 0) - #listed

    -- Search covers the life list and every species Lifer suggested in this run.
    local lifeList, known = nil, {}
    local seen = {}
    for _, row in ipairs(rows) do
      for _, s in ipairs(row.answer and row.answer.suggestions or {}) do
        if not seen[s.id] then
          seen[s.id] = true
          known[#known + 1] = Suggestions.species(s)
        end
      end
    end
    local function searchList()
      if not lifeList then
        lifeList = {}
        for _, s in ipairs(known) do lifeList[#lifeList + 1] = s end
        for _, s in ipairs(LiferApi.species() or {}) do
          if not seen[s.speciesId] then lifeList[#lifeList + 1] = s end
        end
      end
      return lifeList
    end

    local props
    if #listed > 0 then
      local f = LrView.osFactory()
      local list
      props, list = reviewRows(context, listed, searchList, wildlife)
      local header = auto and (plural(confident, "confident match", "confident matches") .. " will be applied. Check the rest.")
        or wildlife and ("Check " .. app .. "'s answers, then apply.")
        or ("Check the players " .. app .. " named, then apply.")
      if hiddenCount > 0 then header = header .. " " .. plural(hiddenCount, "more photo isn't", "more photos aren't") .. " listed; run again on them." end
      local result = LrDialogs.presentModalDialog {
        title = LiferApi.menuTitle("Identify.lua"),
        contents = f:column {
          spacing = f:control_spacing(),
          bind_to_object = props,
          f:static_text { title = header, width = 560, height_in_lines = 2 },
          f:scrolled_view { width = 600, height = 460, horizontal_scroller = false, list },
        },
        actionVerb = "Apply",
      }
      if result ~= "ok" then return end
    end

    local chosen = chosenSpecies(rows, nil)
    for _, c in ipairs(chosenSpecies(listed, props)) do
      if not c.row.auto then chosen[#chosen + 1] = c end
    end
    local players = chosenPlayers(rows, nil)
    for _, p in ipairs(chosenPlayers(listed, props)) do
      if not p.row.auto then players[#players + 1] = p end
    end
    if #chosen == 0 and #players == 0 then return end
    if #chosen > 0 then
      for _, s in ipairs(searchList()) do known[#known + 1] = s end
    end
    if applyKeywords(catalog, chosen, known, players) == "aborted" then
      return LrDialogs.message("Lightroom was busy", "Nothing was tagged. Try again.", "warning")
    end

    local counts = tellLifer(chosen)
    local lines = {}
    if counts.same > 0 then lines[#lines + 1] = app .. " has the same species for " .. plural(counts.same, "photo") .. "." end
    if counts.differs > 0 then
      lines[#lines + 1] = plural(counts.differs, "photo has", "photos have") .. " another species you chose in " .. app .. ", kept as is."
    end
    if counts.problem then lines[#lines + 1] = counts.problem end
    local tagged, seenRow = 0, {}
    for _, list in ipairs({ chosen, players }) do
      for _, c in ipairs(list) do
        if not seenRow[c.row] then
          seenRow[c.row] = true
          tagged = tagged + 1
        end
      end
    end
    LrDialogs.message("Tagged " .. plural(tagged, "photo"), table.concat(lines, " "), "info")
  end)
end)
