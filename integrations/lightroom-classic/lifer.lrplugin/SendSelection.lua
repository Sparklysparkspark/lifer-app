local LrApplication = import "LrApplication"
local LrDialogs = import "LrDialogs"
local LrExportSession = import "LrExportSession"
local LrFileUtils = import "LrFileUtils"
local LrPathUtils = import "LrPathUtils"
local LrProgressScope = import "LrProgressScope"
local LrTasks = import "LrTasks"
local ConnectDialog = require "ConnectDialog"
local LiferApi = require "LiferApi"

local PREFIX = "lifer-from-lightroom-"

-- Exports a crashed or abandoned send left behind; the folder name ends in the time it was made.
local function deleteStaleExports(temp)
  for path in LrFileUtils.directoryEntries(temp) do
    local made = tonumber(LrPathUtils.leafName(path):match("^" .. PREFIX .. "(%d+)$"))
    if made and made < os.time() - 86400 then LrFileUtils.delete(path) end
  end
end

LrTasks.startAsyncTask(function()
  local app = LiferApi.appName()
  if not LiferApi.isDesktop() then
    LrDialogs.message("Send to the " .. app .. " app", "Sending photos works with the " .. app .. " app on this computer. For a server, import them in " .. app .. "'s own import page.", "info")
    return
  end
  local photos = LrApplication.activeCatalog():getTargetPhotos()
  if #photos == 0 then return end
  if not ConnectDialog.ensure() then return end
  if LrDialogs.confirm("Send " .. #photos .. " photo" .. (#photos == 1 and "" or "s") .. " to " .. app .. "?",
      "Lightroom makes full-size JPEG copies, with your keywords and ratings, and " .. app .. " adds them and works out the species. Your Lightroom photos aren't changed.", "Send") ~= "ok" then
    return
  end

  local temp = LrPathUtils.getStandardFilePath("temp")
  deleteStaleExports(temp)
  local folder = LrPathUtils.child(temp, PREFIX .. os.time())
  LrFileUtils.createAllDirectories(folder)
  local session = LrExportSession {
    photosToExport = photos,
    exportSettings = {
      LR_export_destinationType = "specificFolder",
      LR_export_destinationPathPrefix = folder,
      LR_export_useSubfolder = false,
      LR_collisionHandling = "rename",
      LR_format = "JPEG",
      LR_jpeg_quality = 0.92,
      LR_size_doConstrain = false,
      LR_metadata_keywordOptions = "lightroomHierarchical",
      LR_embeddedMetadataOption = "all",
      LR_removeLocationMetadata = false,
      LR_minimizeEmbeddedMetadata = false,
      LR_reimportExportedPhoto = false,
      LR_outputSharpeningOn = false,
    },
  }
  local progress = LrProgressScope { title = "Preparing photos for " .. app }
  local done = 0
  for _, rendition in session:renditions() do
    rendition:waitForRender()
    done = done + 1
    progress:setPortionComplete(done, #photos)
  end
  progress:done()

  local started, err = LiferApi.importFolder(folder)
  if not started then
    LrFileUtils.delete(folder)
    LrDialogs.message("Couldn't send to " .. app, err, "warning")
    return
  end
  LrDialogs.message("Sent to " .. app, app .. " is adding the photos in the background. You can keep working.", "info")

  -- The app copies from the folder while it runs, so it goes only once it says the import ended.
  -- A check that gets no answer proves nothing; after many in a row the day-old cleanup takes it.
  local misses = 0
  for _ = 1, 7200 do
    LrTasks.sleep(3)
    local job, _, status = LiferApi.call("GET", "/api/imports/v1/jobs/" .. tostring(started.id), nil, true)
    if (job and job.running == false) or status == 404 then
      LrFileUtils.delete(folder)
      return
    end
    misses = job and 0 or misses + 1
    if misses >= 20 then return end
  end
end)
