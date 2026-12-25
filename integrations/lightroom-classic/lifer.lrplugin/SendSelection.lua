local LrApplication = import "LrApplication"
local LrDialogs = import "LrDialogs"
local LrFileUtils = import "LrFileUtils"
local LrPathUtils = import "LrPathUtils"
local LrTasks = import "LrTasks"
local ConnectDialog = require "ConnectDialog"
local LiferApi = require "LiferApi"

local MAX_FILES = 10000

-- Each photo's file once (a virtual copy sends its master), with Lightroom's id by path, and the
-- names of files that aren't on disk, which are listed rather than sent.
local function filesOf(catalog, photos)
  local targets, seenPhoto = {}, {}
  local kinds = catalog:batchGetRawMetadata(photos, { "isVirtualCopy", "masterPhoto" })
  for _, photo in ipairs(photos) do
    local m = kinds[photo] or {}
    local target = m.isVirtualCopy and m.masterPhoto or photo
    if not seenPhoto[target] then
      seenPhoto[target] = true
      targets[#targets + 1] = target
    end
  end
  local paths, uuids, missing, seenPath = {}, {}, {}, {}
  local meta = catalog:batchGetRawMetadata(targets, { "path", "uuid" })
  for _, photo in ipairs(targets) do
    local path = (meta[photo] or {}).path
    if path and not seenPath[path] then
      seenPath[path] = true
      if LrFileUtils.exists(path) == "file" then
        paths[#paths + 1] = path
        uuids[path] = meta[photo].uuid
      else
        missing[#missing + 1] = LrPathUtils.leafName(path)
      end
    end
  end
  return paths, uuids, missing
end

-- "a.jpg, b.jpg and 3 more": a long list stays short.
local function namesOf(names)
  local shown = {}
  for i = 1, math.min(#names, 5) do shown[i] = names[i] end
  local text = table.concat(shown, ", ")
  if #names > 5 then text = text .. " and " .. (#names - 5) .. " more" end
  return text
end

local function plural(n, word)
  return n .. " " .. word .. (n == 1 and "" or "s")
end

LrTasks.startAsyncTask(function()
  local app = LiferApi.appName()
  if not LiferApi.isDesktop() then
    LrDialogs.message("Send to the " .. app .. " app", "Sending photos works with the " .. app .. " app on this computer. For a server, import them in " .. app .. "'s own import page.", "info")
    return
  end
  local catalog = LrApplication.activeCatalog()
  local photos = catalog:getTargetPhotos()
  if #photos == 0 then return end
  if not ConnectDialog.ensure() then return end

  local paths, uuids, missing = filesOf(catalog, photos)
  if #paths == 0 then
    LrDialogs.message("Nothing to send", "Lightroom can't find the files for these photos (" .. namesOf(missing) .. "). Is their drive connected?", "warning")
    return
  end
  if #paths > MAX_FILES then
    LrDialogs.message("Too many photos", "Send up to " .. MAX_FILES .. " photos at a time.", "info")
    return
  end
  local note = app .. " adds them where they are, without copying them. Your Lightroom photos aren't changed."
  if #missing > 0 then
    note = note .. "\n\n" .. plural(#missing, "file") .. " can't be found and won't be sent: " .. namesOf(missing) .. "."
  end
  if LrDialogs.confirm("Send " .. plural(#paths, "photo") .. " to " .. app .. "?", note, "Send") ~= "ok" then return end

  local started, err = LiferApi.call("POST", "/api/imports/v1/files", {
    paths = paths,
    mode = "in-place",
    catalog = catalog:getPath(),
    uuids = uuids,
  }, true)
  if not started then
    LrDialogs.message("Couldn't send to " .. app, err, "warning")
    return
  end
  LrDialogs.message("Sent to " .. app, app .. " is adding the photos in the background. You can keep working.", "info")
  if not started.id then return end

  -- The app checks for copies it already holds as part of the import; say so once it knows.
  for _ = 1, 1440 do
    LrTasks.sleep(5)
    local job = LiferApi.call("GET", "/api/imports/v1/jobs/" .. started.id, nil, true)
    if not job then return end
    local copies = job.inBoth and #job.inBoth or 0
    if copies > 0 then
      LrDialogs.message("Already in " .. app, plural(copies, "photo") .. " already in " .. app .. " as a copy " .. (copies == 1 and "was" or "were") .. " left out. To use Lightroom's files for them instead, read this catalogue on " .. app .. "'s Lightroom import page.", "info")
    end
    if job.inBoth or not job.running then return end
  end
end)
