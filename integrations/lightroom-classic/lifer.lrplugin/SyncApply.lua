-- Keep in step, the app to Lightroom: each page of the app's change feed is compared with the
-- photos' keywords and written in one go. The functions above `round` are pure, so they run outside
-- Lightroom; `round` does the talking and the writing.
local Keywords = require "Keywords"

local SyncApply = {}

-- A page taking off more keywords than this asks first.
SyncApply.MASS_REMOVALS = 500

local function trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end

local function parts(text)
  local out = {}
  for raw in text:gmatch("[^>]+") do
    local part = trim(raw)
    if part ~= "" then out[#out + 1] = part end
  end
  return out
end

local function keyOf(path)
  local out = {}
  for i, name in ipairs(path) do out[i] = trim(name):lower() end
  return table.concat(out, "\0")
end

local function leafOf(path) return trim(path[#path] or ""):lower() end

local function under(path, root)
  local r = parts(root)
  if #r == 0 or #path <= #r then return false end
  for i, name in ipairs(r) do
    if trim(path[i]):lower() ~= name:lower() then return false end
  end
  return true
end

local function rootOf(roots, kind, default)
  local root = roots and roots[kind]
  return type(root) == "string" and root:find("%S") and root or default
end

-- The keyword a value lives at, as Tag selection writes it.
function SyncApply.pathFor(value, layout, roots)
  if value.kind == "species" then return Keywords.forSpecies({ scientificName = value.name }, layout, roots) end
  if value.kind == "event" then return Keywords.forEvent(value.name, layout, roots) end
  if value.kind == "tag" then return Keywords.forTag(value.name, layout, roots) end
  local place = parts(value.name)
  if layout ~= Keywords.LAYOUT_TREE then return { place[#place] } end
  local path = parts(rootOf(roots, "place", "Places"))
  for _, name in ipairs(place) do path[#path + 1] = name end
  return path
end

-- A species keyword counts wherever the person keeps it, and a plain tag anywhere outside the
-- roots; everything else is the exact keyword.
local function matcher(value, layout, roots)
  local want = SyncApply.pathFor(value, layout, roots)
  local wantKey, leaf = keyOf(want), leafOf(want)
  if value.kind == "species" then
    return function(path) return leafOf(path) == leaf end
  end
  if value.kind == "tag" and not value.name:find("|", 1, true) then
    local all = { Keywords.STATUS_ROOT }
    for _, kind in ipairs({ "species", "event", "team", "player", "place" }) do
      all[#all + 1] = rootOf(roots, kind, Keywords.ROOTS[kind] or "Places")
    end
    return function(path)
      if leafOf(path) ~= leaf then return false end
      for _, root in ipairs(all) do
        if under(path, root) then return false end
      end
      return true
    end
  end
  return function(path) return keyOf(path) == wantKey end
end

-- What one photo needs: `add` lists keyword paths it lacks, `remove` the positions in `have` (its
-- keywords as paths) to take off. Only values the feed says to drop are ever removed.
function SyncApply.plan(have, item, layout, roots)
  local add, remove, adding, removing = {}, {}, {}, {}
  for _, value in ipairs(item.keywords or {}) do
    local match = matcher(value, layout, roots)
    local found = false
    for _, path in ipairs(have) do
      if match(path) then found = true; break end
    end
    local path = SyncApply.pathFor(value, layout, roots)
    if not found and not adding[keyOf(path)] then
      adding[keyOf(path)] = true
      add[#add + 1] = path
    end
  end
  for _, value in ipairs(item.drop or {}) do
    local match = matcher(value, layout, roots)
    for i, path in ipairs(have) do
      if not removing[i] and match(path) then
        removing[i] = true
        remove[#remove + 1] = i
      end
    end
  end
  table.sort(remove)
  return { add = add, remove = remove }
end

local PICK = { pick = 1, reject = -1, none = 0 }

-- Lightroom's own fields the page changed, as { key, value } pairs for setRawMetadata.
function SyncApply.marks(item)
  local out = {}
  if item.rating ~= nil then out[#out + 1] = { "rating", item.rating > 0 and item.rating or nil } end
  if item.flag ~= nil then out[#out + 1] = { "pickStatus", PICK[item.flag] or 0 } end
  if item.label ~= nil then out[#out + 1] = { "colorNameForLabel", item.label } end
  if item.gps ~= nil then
    out[#out + 1] = { "gps", item.gps ~= "none" and { latitude = item.gps.latitude, longitude = item.gps.longitude } or nil }
  end
  if item.place ~= nil then
    out[#out + 1] = { "country", item.place.country or "" }
    out[#out + 1] = { "stateProvince", item.place.state or "" }
    out[#out + 1] = { "location", item.place.name or "" }
  end
  return out
end

-- The text a templated field gets, by the app's write rule, or nil to leave `have` as it is.
-- `want.own` is the value sent last time, so the app's own earlier text can be replaced.
function SyncApply.textValue(have, want)
  have = have or ""
  local value, own, rule = want.value, want.own, want.rule
  if value == "" or have == value then return nil end
  if rule == "overwrite" then return value end
  if rule == "fillEmpty" then return have == "" and value or nil end
  if have == "" or (own and have == own) then return value end
  if rule ~= "append" then return nil end
  if own then
    local tail = " " .. own
    return have:sub(-#tail) == tail and (have:sub(1, #have - #tail) .. " " .. value) or nil
  end
  return have:sub(-#value) ~= value and (have .. " " .. value) or nil
end

-- What the app is told was written: the page's own values, without removals that were skipped,
-- and the templated fields that now hold what was sent.
function SyncApply.written(item, removals, text)
  return {
    captureId = item.captureId, keywords = item.keywords or {}, drop = removals and item.drop or {},
    rating = item.rating, flag = item.flag, label = item.label, gps = item.gps, text = text,
  }
end

function SyncApply.urlEncode(text)
  return (text:gsub("[^%w%-%._~]", function(c) return string.format("%%%02X", c:byte()) end))
end

-- One round: every page since the cursor kept for this catalogue, each written in one
-- withWriteAccessDo and then reported, so a page Lightroom was too busy for comes again next
-- round. `interactive` (Sync now) says how it went; the background loop stays quiet.
function SyncApply.round(interactive)
  local LrApplication = import "LrApplication"
  local LrDialogs = import "LrDialogs"
  local LrTasks = import "LrTasks"
  local LiferApi = require "LiferApi"
  local prefs = LiferApi.prefs()
  local app = LiferApi.appName()
  local function say(title, text, kind)
    if interactive then LrDialogs.message(title, text, kind or "info") end
  end

  -- The loop and Sync now share this; a round left by a crash frees it after ten minutes.
  if prefs.syncRunningSince and os.time() - prefs.syncRunningSince < 600 then
    say("Already syncing", "Lightroom is already syncing with " .. app .. ". Try again in a moment.")
    return
  end
  local key = LiferApi.key()
  if not key or key == "" then say("Not connected", LiferApi.notConnected(), "warning"); return end
  if not interactive and not LiferApi.isDesktop() then return end
  local problem = LiferApi.instanceProblem()
  if problem then say("Connect again", problem, "warning"); return end

  prefs.syncRunningSince = os.time()
  local ok, err = LrTasks.pcall(function()
    local catalog = LrApplication.activeCatalog()
    local catalogPath = catalog:getPath()
    local cursorKey = LiferApi.address() .. "|" .. catalogPath
    local since = (prefs.syncCursors or {})[cursorKey]
    local written = 0
    while true do
      local route = "/api/lightroom/v1/changes?catalog=" .. SyncApply.urlEncode(catalogPath)
      if since then route = route .. "&since=" .. SyncApply.urlEncode(since) end
      local page, pageErr = LiferApi.call("GET", route, nil, true)
      if not page then say("Couldn't sync with " .. app, pageErr, "warning"); return end
      if not page.keepInStep then
        say("Not kept in step", app .. " isn't keeping this catalogue in step with Lightroom. Turn on Keep in step in " .. app .. "'s settings.")
        return
      end
      if page.paused then
        say("Waiting for you in " .. app, "Keyword removals are waiting for your choice in " .. app .. ". Syncing resumes once you choose.")
        return
      end
      if #(page.items or {}) == 0 then break end

      local layout = prefs.layout
      local work, removals = {}, 0
      for _, item in ipairs(page.items) do
        local photo = catalog:findPhotoByPath(item.path)
        if photo then
          local objects, have = photo:getRawMetadata("keywords") or {}, {}
          for i, keyword in ipairs(objects) do
            local path, k = {}, keyword
            while k do table.insert(path, 1, k:getName()); k = k:getParent() end
            have[i] = path
          end
          local plan = SyncApply.plan(have, item, layout, page.roots)
          removals = removals + #plan.remove
          local sets, text = {}, {}
          for _, want in ipairs(item.text or {}) do
            local current = photo:getFormattedMetadata(want.key) or ""
            local value = SyncApply.textValue(current, want)
            if value then sets[#sets + 1] = { want.key, value } end
            if value or current == want.value then text[#text + 1] = { key = want.key, value = want.value } end
          end
          work[#work + 1] = { photo = photo, item = item, plan = plan, objects = objects, sets = sets, text = text }
        end
      end
      if removals > SyncApply.MASS_REMOVALS and not page.removalsApproved and LrDialogs.confirm(
        "Take off " .. removals .. " keywords?",
        app .. " no longer has these on its photos. Take them off in Lightroom too?",
        "Take them off", "Keep them") ~= "ok" then
        -- Nothing is written and the cursor stays: the app holds this catalogue until the person chooses there.
        local held, holdErr = LiferApi.call("POST", "/api/lightroom/v1/changes/paused",
          { catalog = catalogPath, cursor = since, removals = removals }, true)
        if not held then say("Couldn't sync with " .. app, holdErr, "warning"); return end
        LrDialogs.message("Sync paused", "Nothing was changed. Choose in " .. app .. " whether to take these keywords off; syncing waits until then.")
        return
      end

      local result = catalog:withWriteAccessDo("Sync with " .. app, function()
        local made = {}
        local function keywordAt(names)
          local id = table.concat(names, "\0")
          if not made[id] then
            local parent
            for _, name in ipairs(names) do parent = catalog:createKeyword(name, {}, true, parent, true) end
            made[id] = parent
          end
          return made[id]
        end
        for _, w in ipairs(work) do
          for _, names in ipairs(w.plan.add) do w.photo:addKeyword(keywordAt(names)) end
          for _, i in ipairs(w.plan.remove) do w.photo:removeKeyword(w.objects[i]) end
          -- A field this Lightroom can't set leaves the rest of the photo to be written.
          for _, mark in ipairs(SyncApply.marks(w.item)) do pcall(w.photo.setRawMetadata, w.photo, mark[1], mark[2]) end
          for _, set in ipairs(w.sets) do pcall(w.photo.setRawMetadata, w.photo, set[1], set[2]) end
        end
      end, { timeout = 30 })
      if result == "aborted" then say("Lightroom was busy", "Nothing was synced this time. It tries again in a few minutes."); return end

      local photos = {}
      for _, w in ipairs(work) do photos[#photos + 1] = SyncApply.written(w.item, true, w.text) end
      local told, tellErr = LiferApi.call("POST", "/api/lightroom/v1/changes/applied",
        { catalog = catalogPath, cursor = page.cursor, photos = photos, more = page.more == true }, true)
      if not told then say("Couldn't sync with " .. app, tellErr, "warning"); return end
      -- The cursor moves only once the page is written and reported. Prefs only notice a new table.
      since = page.cursor
      local cursors = {}
      for k, v in pairs(prefs.syncCursors or {}) do cursors[k] = v end
      cursors[cursorKey] = since
      prefs.syncCursors = cursors
      written = written + #work
      if not page.more then break end
    end
    say("In step with " .. app, written == 0 and "Nothing to change." or
      ((written == 1 and "1 photo" or (written .. " photos")) .. " brought up to date."))
  end)
  prefs.syncRunningSince = nil
  if not ok then say("Couldn't sync with " .. app, tostring(err), "warning") end
end

return SyncApply
