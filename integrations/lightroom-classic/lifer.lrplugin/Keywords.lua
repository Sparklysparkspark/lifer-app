-- Which keywords a Lifer species earns, in the layout the user chose. Pure, so it runs outside
-- Lightroom. Names are the scientific name only: Lifer's own files carry it as a plain keyword,
-- so Lifer matches it again when the photo comes back, and a plugin key never sees common names.
local Keywords = {}
local unpack = unpack or table.unpack

Keywords.LAYOUT_FLAT = "flat"
Keywords.LAYOUT_TREE = "tree"
Keywords.SPECIES_ROOT = "Species"
Keywords.STATUS_ROOT = "Lifer"
Keywords.BEST_ENOUGH = 3

local function path(layout, root, name)
  if layout == Keywords.LAYOUT_TREE then return { root, name } end
  return { name }
end

-- A keyword is a list of names from the top of the tree down; flat keywords have one name.
function Keywords.forSpecies(species, layout)
  return path(layout, Keywords.SPECIES_ROOT, species.scientificName)
end

-- "lifer" while the species hasn't been photographed, "target" for a target, and "needs a better
-- photo" when the best photo of a photographed species is under three stars or unrated.
function Keywords.statuses(species, layout)
  local found = {}
  local function add(name) found[#found + 1] = path(layout, Keywords.STATUS_ROOT, name) end
  if species.state ~= "photographed" then add("lifer") end
  if species.isTarget then add("target") end
  if species.state == "photographed" and (species.bestRating == nil or species.bestRating < Keywords.BEST_ENOUGH) then
    add("needs a better photo")
  end
  return found
end

-- Species matching a typed search, on the scientific name and any common name the list has, best
-- matches first, capped.
function Keywords.search(list, query, limit)
  local needle = query:lower():gsub("^%s+", ""):gsub("%s+$", "")
  local starts, contains = {}, {}
  for _, species in ipairs(list) do
    local names = { species.scientificName:lower(), (species.commonName or ""):lower() }
    if needle == "" or names[1]:sub(1, #needle) == needle or names[2]:sub(1, #needle) == needle then
      starts[#starts + 1] = species
    elseif names[1]:find(needle, 1, true) or names[2]:find(needle, 1, true) then
      contains[#contains + 1] = species
    end
  end
  local out = {}
  for _, group in ipairs({ starts, contains }) do
    for _, species in ipairs(group) do
      if #out >= limit then return out end
      out[#out + 1] = species
    end
  end
  return out
end

-- Where a new species keyword goes, learned from the keywords the person already has. `entries` is
-- every keyword in the catalog as { path = { "Animals", "Birds", "Great Blue Heron" }, synonyms = {...} };
-- `known` lists species as { scientificName, commonName } (their life list and Lifer's suggestions).
-- A keyword is a species keyword when its name or a synonym is a known name, or its name looks like a
-- scientific one ("Ardea herodias").
local function lower(s) return s and s:lower() or nil end
local function genusOf(scientific) return lower(scientific:match("^(%S+)")) end
local function isBinomial(name) return name:match("^%u%l+ %l+$") ~= nil or name:match("^%u%l+ %l+ %l+$") ~= nil end

function Keywords.learnLayout(entries, known)
  local names = {}
  for _, k in ipairs(known) do
    if k.scientificName then names[lower(k.scientificName)] = { kind = "scientific", scientific = k.scientificName } end
    if k.commonName then names[lower(k.commonName)] = { kind = "common", scientific = k.scientificName } end
  end
  local layout = { existing = {}, parents = {}, byGenus = {}, count = 0, scientific = 0, common = 0 }
  for _, entry in ipairs(entries) do
    local leaf = entry.path[#entry.path]
    local hit = names[lower(leaf)]
    if not hit and isBinomial(leaf) then hit = { kind = "scientific", scientific = leaf } end
    for _, synonym in ipairs(entry.synonyms or {}) do
      if hit then break end
      local found = names[lower(synonym)] or (isBinomial(synonym) and { scientific = synonym }) or nil
      if found and found.scientific then hit = { kind = "common", scientific = found.scientific } end
    end
    if hit then
      local parent = {}
      for i = 1, #entry.path - 1 do parent[i] = entry.path[i] end
      local key = table.concat(parent, "\0")
      layout.existing[lower(leaf)] = entry.path
      if hit.scientific then layout.existing[lower(hit.scientific)] = entry.path end
      layout.parents[key] = layout.parents[key] or { path = parent, count = 0 }
      layout.parents[key].count = layout.parents[key].count + 1
      if hit.scientific then layout.byGenus[genusOf(hit.scientific)] = parent end
      layout.count = layout.count + 1
      layout[hit.kind] = layout[hit.kind] + 1
    end
  end
  return layout
end

local function sharedStart(paths)
  local out = paths[1] and { unpack(paths[1]) } or {}
  for _, p in ipairs(paths) do
    for i = #out, 1, -1 do
      if p[i] ~= out[i] then
        for j = #out, i, -1 do out[j] = nil end
      end
    end
  end
  return out
end

-- The keyword for one species: { path = {...}, synonyms = {...} }. An existing keyword for it is
-- reused; else it goes beside a species of the same genus, else where most species keywords are,
-- else under what they all share; with none to learn from, the chosen layout under "Species".
function Keywords.place(layout, species, defaultLayout)
  local scientific, common = species.scientificName, species.commonName
  local existing = layout.existing[lower(scientific)] or (common and layout.existing[lower(common)])
  if existing then return { path = existing, synonyms = {} } end
  local useScientific = layout.count > 0 and layout.scientific > layout.common
  local name = (useScientific or not common) and scientific or common
  local other = name == scientific and common or scientific
  local synonyms = (other and other ~= name) and { other } or {}
  if layout.count == 0 then
    local p = path(defaultLayout or Keywords.LAYOUT_TREE, Keywords.SPECIES_ROOT, name)
    return { path = p, synonyms = synonyms }
  end
  local parent = layout.byGenus[genusOf(scientific)]
  if not parent then
    local best, all = nil, {}
    for _, p in pairs(layout.parents) do
      all[#all + 1] = p.path
      if not best or p.count > best.count then best = p end
    end
    parent = best.count * 2 > layout.count and best.path or sharedStart(all)
  end
  local p = { unpack(parent) }
  p[#p + 1] = name
  return { path = p, synonyms = synonyms }
end

return Keywords
