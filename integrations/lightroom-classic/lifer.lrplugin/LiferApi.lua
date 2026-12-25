-- Everything that talks to Lifer or Beaver. One address, the one the user typed in Connect (the
-- desktop app on this computer by default, or their own server), and only the app's public routes
-- with the scoped key it issued. Nothing here contacts any other host.
local LrHttp = import "LrHttp"
local LrPasswords = import "LrPasswords"
local LrPrefs = import "LrPrefs"
local LrTasks = import "LrTasks"
local Json = require "Json"
local STAMPED = require "AppName"

local LiferApi = {}

LiferApi.PLUGIN_ID = "app.lifer.lightroom-classic"
LiferApi.SCOPES = { "userdata.read", "userdata.write", "imports.write", "identify" }
LiferApi.DEFAULT_ADDRESS = "http://127.0.0.1:4310"

local KEY_NAME = "lifer-api-key"

local function prefs()
  local p = LrPrefs.prefsForPlugin()
  if p.address == nil then p.address = LiferApi.DEFAULT_ADDRESS end
  if p.layout == nil then p.layout = "tree" end
  return p
end

LiferApi.prefs = prefs

function LiferApi.address()
  return (prefs().address:gsub("/+$", ""))
end

-- The desktop app answers on this computer; a server pairs with a code from its settings.
function LiferApi.isDesktop()
  local a = LiferApi.address()
  return a:find("^https?://127%.0%.0%.1[:/]") ~= nil or a:find("^https?://127%.0%.0%.1$") ~= nil
    or a:find("^https?://localhost[:/]") ~= nil or a:find("^https?://localhost$") ~= nil
end

function LiferApi.key()
  return LrPasswords.retrieve(KEY_NAME, LiferApi.address())
end

function LiferApi.saveKey(key)
  LrPasswords.store(KEY_NAME, key, LiferApi.address())
end

function LiferApi.forgetKey()
  LrPasswords.store(KEY_NAME, "", LiferApi.address())
end

local function statusOf(headers)
  return headers and headers.status or 0
end

local seen = {}

-- What answers at the address, from the public /health route (no key): { app, instanceId }, or nil.
-- Kept for a short while so one command asks once. Outside a task it only reads what it kept.
function LiferApi.server(fresh)
  local address = LiferApi.address()
  local kept = seen.address == address
  if kept and not fresh and os.time() - seen.at < 30 then return seen.value end
  if not LrTasks.canYield() then return kept and seen.value or nil end
  local text, info = LrHttp.get(address .. "/health", {}, 5)
  local data = statusOf(info) == 200 and text and Json.decode(text) or nil
  seen = { address = address, at = os.time(), value = type(data) == "table" and data or nil }
  return seen.value
end

-- On this computer the app that answers names itself; a server's /health always says lifer, so a
-- server, or no answer, takes the name stamped at install. Pure.
function LiferApi.appNameFrom(health, isDesktop, stamped)
  local app = isDesktop and type(health) == "table" and health.app
  if app == "lifer" or app == "beaver" then return (app:gsub("^%l", string.upper)) end
  return stamped
end

function LiferApi.appName()
  return LiferApi.appNameFrom(LiferApi.server(), LiferApi.isDesktop(), STAMPED)
end

-- A menu item's title as installed, without its "...", for copy that names a menu path.
function LiferApi.menuTitle(file)
  local ok, info = pcall(require, "Info")
  for _, item in ipairs(ok and type(info) == "table" and info.LrLibraryMenuItems or {}) do
    if item.file == file then return (item.title:gsub("%.+$", "")) end
  end
  return STAMPED
end

function LiferApi.notConnected()
  return "Connect to " .. LiferApi.appName() .. " first (Library > Plug-in Extras > " .. LiferApi.menuTitle("Connect.lua") .. ")."
end

-- The decoded answer, or nil, a sentence the user can read, the HTTP status (0 when Lifer didn't
-- answer) and the error's `code` from Lifer, if any.
local function answer(text, info)
  local status = statusOf(info)
  local app = LiferApi.appName()
  if status == 0 or text == nil then
    return nil, app .. " didn't answer at " .. LiferApi.address() .. ". Is " .. app .. " open?", 0
  end
  local data = Json.decode(text)
  local code = type(data) == "table" and data.code or nil
  if status == 401 then return nil, app .. " no longer accepts this connection. Connect again.", status end
  if status >= 400 then
    return nil, (type(data) == "table" and data.error) or (app .. " said no (" .. tostring(status) .. ")."), status, code
  end
  return data or {}
end

local function keyHeaders(headers)
  local key = LiferApi.key()
  if not key or key == "" then return nil end
  headers[#headers + 1] = { field = "x-api-key", value = key }
  return headers
end

local function call(method, route, body, withKey)
  local headers = { { field = "Content-Type", value = "application/json" }, { field = "x-lifer-client", value = "1" } }
  if withKey and not keyHeaders(headers) then return nil, LiferApi.notConnected(), 401 end
  local url = LiferApi.address() .. route
  if method == "GET" then return answer(LrHttp.get(url, headers, 30)) end
  return answer(LrHttp.post(url, Json.encode(body or {}), headers, method, 600))
end

LiferApi.call = call

-- Which library answers is kept per address at pairing. Prefs only notice a new table, hence the copy.
local function rememberInstance(id)
  if not id then return end
  local all = {}
  for address, known in pairs(prefs().instances or {}) do all[address] = known end
  all[LiferApi.address()] = id
  prefs().instances = all
end

-- "changed" only when both ids are known and differ: an older server or a database still starting
-- has none. Pure.
function LiferApi.instanceState(stored, answered)
  if stored == nil or answered == nil then return "unknown" end
  return stored == answered and "same" or "changed"
end

-- A sentence when the library at this address isn't the one the plugin paired with, else nil.
-- Keys already belong to one database; this catches a library restored at the same address.
function LiferApi.instanceProblem()
  local answered = (LiferApi.server(true) or {}).instanceId
  local stored = (prefs().instances or {})[LiferApi.address()]
  if LiferApi.instanceState(stored, answered) == "changed" then
    return LiferApi.appName() .. "'s library at this address has changed. Connect again."
  end
  -- Paired before this check existed: the library answering now is the one the key belongs to.
  if stored == nil then rememberInstance(answered) end
  return nil
end

local function paired(key)
  LiferApi.saveKey(key)
  rememberInstance((LiferApi.server(true) or {}).instanceId)
  return true
end

-- Desktop: ask the app to show a code and wait for the user to Allow it in its window.
-- `onCode` is told the code to show; `cancelled` is polled between checks.
function LiferApi.pairOnDesktop(onCode, cancelled)
  local started, err = call("POST", "/api/plugins/v1/pair-requests", {
    pluginId = LiferApi.PLUGIN_ID,
    name = LiferApi.appName() .. " for Lightroom Classic",
    scopes = LiferApi.SCOPES,
  }, false)
  if not started then return nil, err end
  onCode(started.code)
  while not cancelled() do
    LrTasks.sleep(1.5)
    local status, problem = call("GET", "/api/plugins/v1/pair-requests/" .. started.id, nil, false)
    if not status then return nil, problem end
    if status.status == "approved" then
      return paired(status.key)
    elseif status.status == "denied" then
      return nil, LiferApi.appName() .. " said no. Nothing was connected."
    elseif status.status == "expired" then
      return nil, "That request ran out of time. Try again."
    end
  end
  return nil, "Cancelled."
end

-- Server: the code comes from the server's Settings > Connected apps > Pair an app.
function LiferApi.pairWithCode(code)
  local result, err = call("POST", "/api/plugins/v1/pair", {
    pluginId = LiferApi.PLUGIN_ID,
    name = LiferApi.appName() .. " for Lightroom Classic",
    scopes = LiferApi.SCOPES,
    code = code,
  }, false)
  if not result then return nil, err end
  return paired(result.key)
end

-- Every species the user has marked or photographed, deletions left out.
function LiferApi.species()
  local out, cursor = {}, nil
  repeat
    local route = "/api/userdata/v1/species?limit=500"
    if cursor then route = route .. "&cursor=" .. cursor end
    local page, err = call("GET", route, nil, true)
    if not page then return nil, err end
    for _, item in ipairs(page.items or {}) do
      if item.deletedAt == nil then out[#out + 1] = item end
    end
    cursor = page.nextCursor
  until cursor == nil
  return out
end

-- Asks Lifer (desktop only) to import a folder; it copies the files and works in the background.
function LiferApi.importFolder(path)
  return call("POST", "/api/imports/v1/folders", { path = path, mode = "copy" }, true)
end

-- Ranks the species in a file Lifer can read on this computer. `hints` (lat, lon, takenAt) fill in
-- what the file lacks. Nothing is imported.
function LiferApi.identifyPath(path, hints)
  local body = { path = path }
  for k, v in pairs(hints) do body[k] = v end
  return call("POST", "/api/imports/v1/identify", body, true)
end

-- The same for a JPEG Lightroom rendered, sent along and deleted by Lifer once ranked. `liferPath`,
-- the photo's own path, lets Lifer use what it already knows about that photo.
function LiferApi.identifyUpload(filePath, hints, liferPath)
  local headers = keyHeaders({ { field = "x-lifer-client", value = "1" } })
  if not headers then return nil, LiferApi.notConnected(), 401 end
  local content = { { name = "file", filePath = filePath, fileName = "photo.jpg", contentType = "image/jpeg" } }
  for k, v in pairs(hints) do
    -- A list (the keywords) goes one item per line.
    content[#content + 1] = { name = k, value = type(v) == "table" and table.concat(v, "\n") or tostring(v) }
  end
  if liferPath then content[#content + 1] = { name = "path", value = liferPath } end
  return answer(LrHttp.postMultipart(LiferApi.address() .. "/api/imports/v1/identify/upload", content, headers, 600))
end

-- The countries the user downloaded, for photos with no place of their own. Nil when unreachable.
function LiferApi.places()
  local found = call("GET", "/api/imports/v1/identify/places", nil, true)
  return found and found.places
end

-- Tells Lifer the species confirmed here for photos it already has; it never imports any.
function LiferApi.confirmSpecies(photos)
  return call("POST", "/api/imports/v1/identify/confirm", { photos = photos }, true)
end

-- A species by its scientific name (or a former one), for a name typed into the search.
function LiferApi.lookUp(name)
  local found, err = call("POST", "/api/imports/v1/species-lookup", { scientificNames = { name } }, true)
  if not found then return nil, err end
  local match = found.matches and found.matches[1]
  return match and { speciesId = match.speciesId, scientificName = match.scientificName } or nil
end

return LiferApi
