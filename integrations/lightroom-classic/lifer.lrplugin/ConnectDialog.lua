-- The Connect dialog, also offered when another command finds the plugin not connected.
local LrDialogs = import "LrDialogs"
local LrFunctionContext = import "LrFunctionContext"
local LrBinding = import "LrBinding"
local LrProgressScope = import "LrProgressScope"
local LrTasks = import "LrTasks"
local LrView = import "LrView"
local LiferApi = require "LiferApi"

local function connect(context)
  local f = LrView.osFactory()
  local props = LrBinding.makePropertyTable(context)
  local app = LiferApi.appName()
  props.address = LiferApi.prefs().address
  props.code = ""
  props.message = ""
  props.busy = false
  local cancelled = false

  local function work()
    LiferApi.prefs().address = props.address
    props.busy = true
    local ok, err
    if LiferApi.isDesktop() then
      ok, err = LiferApi.pairOnDesktop(function(code)
        props.message = "In " .. app .. ", check that the code is " .. code .. " and choose Allow."
      end, function() return cancelled end)
    else
      ok, err = LiferApi.pairWithCode(props.code)
    end
    props.busy = false
    if ok then
      LrDialogs.message("Connected to " .. app, "To name the species in your photos, select them, then choose Library > Plug-in Extras > " .. LiferApi.menuTitle("Identify.lua") .. ".", "info")
    elseif err ~= "Cancelled." then
      props.message = err
    end
  end

  local contents = f:column {
    spacing = f:control_spacing(),
    bind_to_object = props,
    f:static_text { title = app .. " address", font = "<system/bold>" },
    f:edit_field { value = LrView.bind "address", width_in_chars = 36 },
    f:static_text {
      title = "The " .. app .. " app on this computer is http://127.0.0.1:4310. For your own server, use its address and a pairing code from Settings > Connected apps.",
      width = 420, height_in_lines = 3,
    },
    f:row {
      f:static_text { title = "Pairing code (servers only)" },
      f:edit_field { value = LrView.bind "code", width_in_chars = 8 },
    },
    f:static_text { title = LrView.bind "message", width = 420, height_in_lines = 2 },
    f:push_button {
      title = "Connect",
      enabled = LrView.bind { key = "busy", transform = function(v) return not v end },
      action = function() LrTasks.startAsyncTask(work) end,
    },
  }
  local result = LrDialogs.presentModalDialog { title = "Connect to " .. app, contents = contents, actionVerb = "Done", cancelVerb = "< exclude >" }
  cancelled = true
  return result
end

local ConnectDialog = {}

-- Pairs the plugin with the app. Must run inside a task.
function ConnectDialog.show()
  return LrFunctionContext.callWithContext("liferConnect", connect)
end

-- True once the plugin has a key for the library it paired with. With the app on this computer it
-- pairs right here: the user chooses Allow in the app and the command carries on. A server needs
-- its code, so the dialog. A library that changed stops the command with the Connect dialog.
function ConnectDialog.ensure()
  local key = LiferApi.key()
  if key and key ~= "" then
    local problem = LiferApi.instanceProblem()
    if not problem then return true end
    if LrDialogs.confirm(problem, nil, LiferApi.menuTitle("Connect.lua") .. "...") == "ok" then ConnectDialog.show() end
    return false
  end
  if not LiferApi.isDesktop() then
    ConnectDialog.show()
    key = LiferApi.key()
    return key ~= nil and key ~= ""
  end
  local app = LiferApi.appName()
  local progress = LrProgressScope { title = "Connecting to " .. app }
  progress:setCancelable(true)
  progress:setCaption("Opening " .. app .. "...")
  local ok, err = LiferApi.pairOnDesktop(function(code)
    progress:setCaption("In " .. app .. ", check that the code is " .. code .. " and choose Allow")
  end, function() return progress:isCanceled() end)
  progress:done()
  if ok then return true end
  if err ~= "Cancelled." then
    LrDialogs.message("Couldn't connect to " .. app, err .. "\n\nIs the " .. app .. " app open?", "warning")
  end
  return false
end

return ConnectDialog
