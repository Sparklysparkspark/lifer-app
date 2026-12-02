-- How Lifer's answer for one photo reads in the results dialog. Pure, so it runs outside Lightroom.
local Suggestions = {}

-- A species as the plugin keeps it, from a suggestion in Lifer's answer.
function Suggestions.species(s)
  return {
    speciesId = s.id,
    scientificName = s.scientific_name,
    commonName = s.common_name,
    matchPercent = s.matchPercent,
    confident = s.confident == true,
    newForLifeList = s.newForLifeList == true,
  }
end

function Suggestions.name(species)
  return species.commonName or species.scientificName
end

-- "Bald Eagle 92%", as the alternatives popup lists it.
function Suggestions.label(species)
  if species.matchPercent then return Suggestions.name(species) .. " " .. math.floor(species.matchPercent + 0.5) .. "%" end
  return Suggestions.name(species)
end

local function article(word)
  return word:match("^[AEIOUaeiou]") and "an" or "a"
end

-- The row's headline and whether it is ticked to apply at first. Only a confident top pick is.
function Suggestions.summary(answer)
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

return Suggestions
