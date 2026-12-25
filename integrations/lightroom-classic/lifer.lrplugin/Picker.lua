-- The species search dialog, shared by Tag selection and Identify. Must run inside a task.
local LrBinding = import "LrBinding"
local LrDialogs = import "LrDialogs"
local LrFunctionContext = import "LrFunctionContext"
local LrView = import "LrView"
local LiferApi = require "LiferApi"
local Keywords = require "Keywords"

local Picker = {}
local MAX_SHOWN = 50

local function title(s)
  if s.commonName then return s.commonName .. " (" .. s.scientificName .. ")" end
  return s.scientificName
end

-- Returns { species, copyRating } or nil when cancelled. With `opts.withRating`, offers to copy
-- the app's best rating. A typed scientific name that isn't listed is looked up in the app.
function Picker.choose(list, opts)
  local result
  LrFunctionContext.callWithContext("liferPick", function(context)
    local f = LrView.osFactory()
    local props = LrBinding.makePropertyTable(context)
    props.query = ""
    props.rating = false
    local function refresh()
      local items = {}
      for _, s in ipairs(Keywords.search(list, props.query, MAX_SHOWN)) do
        items[#items + 1] = { title = title(s), value = s }
      end
      props.items = items
      props.pick = items[1] and items[1].value or nil
    end
    refresh()
    props:addObserver("query", refresh)
    local contents = f:column {
      spacing = f:control_spacing(),
      bind_to_object = props,
      f:edit_field { value = LrView.bind "query", immediate = true, width_in_chars = 36 },
      f:popup_menu { items = LrView.bind "items", value = LrView.bind "pick", width_in_chars = 36 },
      opts.withRating and f:checkbox {
        title = "Give unrated photos " .. LiferApi.appName() .. "'s best star rating for this species", value = LrView.bind "rating",
      } or nil,
    }
    if LrDialogs.presentModalDialog { title = opts.title, contents = contents, actionVerb = opts.actionVerb or "Choose" } == "ok" then
      result = { species = props.pick, copyRating = props.rating, query = props.query }
    end
  end)
  if result and not result.species and result.query:find("%S") then
    result.species = LiferApi.lookUp(result.query:gsub("^%s+", ""):gsub("%s+$", ""))
    if not result.species then LrDialogs.message("No species called " .. result.query, nil, "info") end
  end
  return result
end

return Picker
