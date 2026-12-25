-- The publish service: each photo renders once into the folder the app's edits rule gives it, and
-- joins the photo it came from as a version, where it is. Republishing replaces that file and the
-- app reads it again; removing a photo from the service sends its version to the app's Trash.
-- Desktop only: a server can't read files on this computer.
local LiferApi = require "LiferApi"

local Publish = {}

-- Not a choice in the Export dialog, only a publish service.
Publish.supportsIncrementalPublish = "only"
-- Lifer picks the folder and the name.
Publish.hideSections = { "exportLocation", "fileNaming" }
Publish.canExportVideo = false
Publish.exportPresetFields = {}
-- Only develop changes call for a republish: keywords and titles travel another way.
Publish.metadataThatTriggersRepublish = function() return { default = false } end
Publish.titleForGoToPublishedCollection = "disable"
Publish.titleForGoToPublishedPhoto = "disable"

function Publish.getCollectionBehaviorInfo()
  return { defaultCollectionName = "Versions", defaultCollectionCanBeDeleted = false, canAddCollection = true, maxCollectionSetDepth = 0 }
end

function Publish.sectionsForTopOfDialog(f)
  local app = LiferApi.appName()
  local note = LiferApi.isDesktop()
      and ("Each photo is rendered into the folder " .. app .. " files its edits in, and shows in " .. app .. " as a version of its original. Removing a photo here moves that version to " .. app .. "'s Trash.")
    or ("Publishing works with the " .. app .. " app on this computer, not with a server.")
  return { { title = app, f:row { f:static_text { title = note, fill_horizontal = 1, height_in_lines = 3 } } } }
end

-- "IMG_0001-Edit.jpg", a virtual copy "IMG_0001-Black and White.jpg", and "IMG_0001-Edit 2.jpg" when
-- that name is taken. Characters no file system takes are dropped. Pure.
function Publish.fileName(sourcePath, copyName, extension, n)
  local stem = (sourcePath:match("([^/\\]+)$") or sourcePath):gsub("%.[^.]*$", "")
  local suffix = copyName and copyName:gsub("[%c/\\:*?\"<>|]", ""):gsub("^%s+", ""):gsub("%s+$", ""):sub(1, 80) or ""
  if suffix == "" then suffix = "Edit" end
  if n and n > 1 then suffix = suffix .. " " .. n end
  return stem .. "-" .. suffix .. "." .. extension:lower()
end

-- Its own folder's drive, when that is a drive: "/Volumes/Archive A", "D:\". Pure.
function Publish.driveOf(folder)
  return folder:match("^(/Volumes/[^/]+)") or folder:match("^(%a:\\)")
end

local function encode(text)
  return (text:gsub("[^%w%-%._~]", function(c) return string.format("%%%02X", c:byte()) end))
end

-- Replaces `dest` with the rendered file only once a full copy sits beside it, so a failed copy
-- never loses the version already there.
local function place(LrFileUtils, rendered, dest)
  local partial = dest .. ".publishing"
  LrFileUtils.delete(partial)
  if not LrFileUtils.copy(rendered, partial) then return false end
  if LrFileUtils.exists(dest) then LrFileUtils.delete(dest) end
  local ok = LrFileUtils.move(partial, dest)
  LrFileUtils.delete(rendered)
  return ok
end

-- Where this photo's version goes: the file published before (same format), else a free name in
-- the folder the app gives. Nil and a sentence when it can't go anywhere yet.
local function destinationFor(LrFileUtils, LrPathUtils, source, copyName, extension, publishedId)
  local route = "/api/imports/v1/versions/destination?path=" .. encode(source)
  if publishedId then route = route .. "&versionId=" .. encode(publishedId) end
  local where, err = LiferApi.call("GET", route, nil, true)
  if not where then return nil, err end
  if where.file and LrPathUtils.extension(where.file):lower() == extension:lower() then return where.file end
  local drive = Publish.driveOf(where.folder)
  if drive and LrFileUtils.exists(drive) ~= "directory" then
    return nil, "The drive " .. LiferApi.appName() .. " files these edits on isn't connected."
  end
  LrFileUtils.createAllDirectories(where.folder)
  local n, dest = 1, nil
  repeat
    dest = LrPathUtils.child(where.folder, Publish.fileName(source, copyName, extension, n))
    n = n + 1
  until not LrFileUtils.exists(dest)
  return dest
end

function Publish.processRenderedPhotos(functionContext, exportContext)
  local LrFileUtils = import "LrFileUtils"
  local LrPathUtils = import "LrPathUtils"
  local app = LiferApi.appName()
  local count = exportContext.exportSession:countRenditions()
  local progress = exportContext:configureProgress { title = count == 1 and ("Publishing a photo to " .. app) or ("Publishing " .. count .. " photos to " .. app) }
  -- Checked once, before anything is written: a server, no connection, or another library.
  local stop = not LiferApi.isDesktop() and ("Publishing works with the " .. app .. " app on this computer.") or nil
  if not stop and not require("ConnectDialog").ensure() then stop = "Not connected to " .. app .. "." end

  for _, rendition in exportContext:renditions { stopIfCanceled = true } do
    local ok, rendered = rendition:waitForRender()
    if progress:isCanceled() then break end
    local problem = stop or (not ok and rendered) or nil
    if not problem then
      local photo = rendition.photo
      local source = photo:getRawMetadata("path")
      local copyName = photo:getRawMetadata("isVirtualCopy") and photo:getFormattedMetadata("copyName") or nil
      local dest, err = destinationFor(LrFileUtils, LrPathUtils, source, copyName, LrPathUtils.extension(rendered), rendition.publishedPhotoId)
      if not dest then
        problem = err
      elseif not place(LrFileUtils, rendered, dest) then
        problem = "Couldn't save the file in " .. LrPathUtils.parent(dest) .. "."
      else
        local linked, linkErr = LiferApi.call("POST", "/api/imports/v1/versions", { exportPath = dest, sourcePath = source, copyName = copyName }, true)
        if linked then rendition:recordPublishedPhotoId(linked.versionId) else problem = linkErr end
      end
    end
    if problem then rendition:uploadFailed(problem) end
  end
end

function Publish.deletePhotosFromPublishedCollection(publishSettings, arrayOfPhotoIds, deletedCallback)
  local app = LiferApi.appName()
  if not LiferApi.isDesktop() then error("Publishing works with the " .. app .. " app on this computer.") end
  local problem = LiferApi.instanceProblem()
  if problem then error(problem) end
  local done, err = LiferApi.call("DELETE", "/api/imports/v1/versions", { ids = arrayOfPhotoIds }, true)
  if not done then error(err) end
  -- The app left alone what isn't a version it published (gone already, or split off): Lightroom
  -- can let go of those too.
  for _, id in ipairs(arrayOfPhotoIds) do deletedCallback(id) end
end

return Publish
