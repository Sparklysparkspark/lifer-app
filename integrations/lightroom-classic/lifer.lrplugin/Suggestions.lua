-- How Lifer's answer for one photo reads in the results dialog. Pure, so it runs outside Lightroom.
local Suggestions = {}

-- The app's name in row copy; Identify sets it to the app that answers.
Suggestions.app = require "AppName"

-- A species as the plugin keeps it, from a suggestion in Lifer's answer.
function Suggestions.species(s)
  return {
    speciesId = s.id,
    scientificName = s.scientific_name,
    commonName = s.common_name,
    matchPercent = s.matchPercent,
    confident = s.confident == true,
    newForLifeList = s.newForLifeList == true,
    named = s.source == "keyword_tag",
  }
end

function Suggestions.name(species)
  return species.commonName or species.scientificName
end

-- The choices in order: the species Lifer already has for the photo first, then Lifer's ranking.
function Suggestions.choices(answer)
  local list, inLifer = {}, answer.inLifer
  if inLifer then
    list[1] = {
      speciesId = inLifer.speciesId,
      scientificName = inLifer.scientificName,
      commonName = inLifer.commonName,
      inLifer = true,
      confident = inLifer.confirmed == true,
    }
  end
  for _, s in ipairs(answer.suggestions or {}) do
    if not (inLifer and s.id == inLifer.speciesId) then list[#list + 1] = Suggestions.species(s) end
  end
  return list
end

-- "Bald Eagle 92%", as the alternatives popup lists it.
function Suggestions.label(species)
  if species.inLifer then return Suggestions.name(species) .. " (in " .. Suggestions.app .. ")" end
  if species.named then return Suggestions.name(species) .. " (from your folder or keyword)" end
  if species.matchPercent then return Suggestions.name(species) .. " " .. math.floor(species.matchPercent + 0.5) .. "%" end
  return Suggestions.name(species)
end

local function article(word)
  return word:match("^[AEIOUaeiou]") and "an" or "a"
end

-- The row's headline and whether it is ticked to apply at first. Only a confident top pick is.
function Suggestions.summary(answer)
  -- What Lifer already has wins: the folder or the user named it, which beats a guess.
  if answer.inLifer then
    return "In " .. Suggestions.app .. ": " .. Suggestions.name(Suggestions.choices(answer)[1]), answer.inLifer.confirmed == true
  end
  if answer.notWildlife then
    return "No wildlife found", false
  end
  local top = answer.suggestions and answer.suggestions[1]
  if not top then return "No match", false end
  local species = Suggestions.species(top)
  if not species.confident and top.probably and top.probably.name then
    return "Probably " .. article(top.probably.name) .. " " .. top.probably.name, false
  end
  local line = Suggestions.label(species)
  if species.newForLifeList then line = line .. " (new for your life list)" end
  return line, species.confident
end

-- The players the app named in the photo (Sports), as "Player|Name" tags for Keywords.forTag.
function Suggestions.players(answer)
  local tags = {}
  for _, p in ipairs(answer and answer.players or {}) do
    if type(p.name) == "string" and p.name:find("%S") then tags[#tags + 1] = "Player|" .. p.name end
  end
  return tags
end

-- "Players: Sam Lee, Ana Ruiz", the row's checkbox.
function Suggestions.playersLine(answer)
  local names = {}
  for i, tag in ipairs(Suggestions.players(answer)) do names[i] = tag:sub(#"Player|" + 1) end
  return (#names == 1 and "Player: " or "Players: ") .. table.concat(names, ", ")
end

-- Lightroom's keyword text ("Red Fox, Kits, Dunes") as a list.
function Suggestions.keywordList(text)
  local list = {}
  for part in (text or ""):gmatch("[^,]+") do
    local keyword = part:match("^%s*(.-)%s*$")
    if keyword ~= "" then list[#list + 1] = keyword end
  end
  return list
end

-- Whether a photo says where it was taken: GPS, or a country in its location fields.
function Suggestions.hasPlace(hints)
  return hints.lat ~= nil or hints.isoCountryCode ~= nil or hints.country ~= nil
end

return Suggestions
