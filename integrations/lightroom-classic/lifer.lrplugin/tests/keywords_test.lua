-- Run with: lua tests/keywords_test.lua (from lifer.lrplugin). Plain asserts, no framework.
package.path = "./?.lua;" .. package.path
local Json = require("Json")
local Keywords = require("Keywords")
local Suggestions = require("Suggestions")

local function eq(a, b, label)
  assert(a == b, (label or "") .. ": expected " .. tostring(b) .. ", got " .. tostring(a))
end

-- JSON
local doc = Json.decode('{"items":[{"scientificName":"Ardea herodias","bestRating":4,"isTarget":false,"x":null}],"nextCursor":null}')
eq(doc.items[1].scientificName, "Ardea herodias", "decode string")
eq(doc.items[1].bestRating, 4, "decode number")
eq(doc.items[1].isTarget, false, "decode false")
eq(doc.nextCursor, nil, "decode null")
eq(Json.decode('"\\u00e9\\n"'), "\195\169\n", "escapes")
local bad, why = Json.decode("{nope")
eq(bad, nil, "bad json")
assert(why, "bad json says why")
eq(Json.encode({ pluginId = "a.b", scopes = { "x", "y" } }):find('"scopes":%["x","y"%]') ~= nil, true, "encode")
eq(Json.encode({}), "[]", "empty table")
os.setlocale("en_US.UTF-8")
eq(Json.encode("Łódź/Ärger.jpg\t"), '"Łódź/Ärger.jpg\\t"', "utf-8 kept under a UTF-8 locale")
os.setlocale("C")

-- Keywords
local heron = { scientificName = "Ardea herodias", state = "photographed", isTarget = false, bestRating = 2 }
eq(table.concat(Keywords.forSpecies(heron, "flat"), "|"), "Ardea herodias", "flat")
eq(table.concat(Keywords.forSpecies(heron, "tree"), "|"), "Species|Ardea herodias", "tree")
local s = Keywords.statuses(heron, "tree")
eq(#s, 1, "one status")
eq(table.concat(s[1], "|"), "Lifer|needs a better photo", "needs better photo")
local wish = { scientificName = "Strix nebulosa", state = nil, isTarget = true, bestRating = nil }
local w = Keywords.statuses(wish, "flat")
eq(#w, 2, "target and lifer")
eq(w[1][1], "lifer", "lifer first")
eq(w[2][1], "target", "then target")
eq(#Keywords.statuses({ scientificName = "x y", state = "photographed", bestRating = 5 }, "flat"), 0, "good photo")

-- Events and tags, under the product plan's roots, renamed roots, and flat.
local k = function(t) return table.concat(t, "|") end
eq(k(Keywords.forEvent("Spring Final", "tree")), "Events|Spring Final", "event tree")
eq(k(Keywords.forEvent("Spring Final", "flat")), "Spring Final", "event flat")
eq(k(Keywords.forTag("Team|Lions", "tree")), "Teams|Lions", "team")
eq(k(Keywords.forTag("Player|Sam Lee", "tree")), "Players|Sam Lee", "player")
eq(k(Keywords.forTag("Camera|Night", "tree")), "Camera|Night", "facet A|B is A > B")
eq(k(Keywords.forTag("flight shot", "tree")), "flight shot", "plain tag at the top")
eq(k(Keywords.forTag("Team|Lions", "flat")), "Lions", "team flat")
eq(k(Keywords.forTag("Camera|Night", "flat")), "Night", "facet flat")
eq(k(Keywords.forTag("flight shot", "flat")), "flight shot", "plain flat")
local roots = { event = "Shoots > Events", team = "Clubs", player = " ", species = "Animals > Wild" }
eq(k(Keywords.forEvent("Final", "tree", roots)), "Shoots|Events|Final", "renamed event root")
eq(k(Keywords.forTag("Team|Lions", "tree", roots)), "Clubs|Lions", "renamed team root")
eq(k(Keywords.forTag("Player|Sam Lee", "tree", roots)), "Players|Sam Lee", "blank root keeps the default")
eq(k(Keywords.forSpecies(heron, "tree", roots)), "Animals|Wild|Ardea herodias", "renamed species root")
eq(k(Keywords.forSpecies(heron, "flat", roots)), "Ardea herodias", "flat ignores roots")

-- The picker's search across kinds.
local mixed = {
  { kind = "tag", name = "Lion dance" },
  { kind = "player", name = "Sam Lee", number = 23 },
  { kind = "team", name = "Lions" },
  { kind = "event", name = "Lions v Bears", year = 2026 },
  { kind = "species", name = "Lion", alt = "Panthera leo" },
  { kind = "team", name = "Sea Lions" },
}
local names = function(found) local o = {} for i, e in ipairs(found) do o[i] = e.name end return table.concat(o, "|") end
eq(names(Keywords.searchAll(mixed, "lion", 10)), "Lion|Lions v Bears|Lions|Sea Lions|Lion dance", "grouped by kind, starts first")
eq(names(Keywords.searchAll(mixed, "panthera", 10)), "Lion", "species by scientific name")
eq(names(Keywords.searchAll(mixed, "#23", 10)), "Sam Lee", "number")
eq(names(Keywords.searchAll(mixed, "#7", 10)), "", "no such number")
eq(#Keywords.searchAll(mixed, "", 3), 3, "capped")
eq(Keywords.label(mixed[2]), "Player: Sam Lee #23", "player label")
eq(Keywords.label(mixed[4]), "Event: Lions v Bears (2026)", "event label")
eq(Keywords.label(mixed[5]), "Species: Lion (Panthera leo)", "species label")
eq(Keywords.label({ kind = "tag", name = "Night", facet = "Camera" }), "Camera: Night", "facet label")
eq(Keywords.label(mixed[1]), "Tag: Lion dance", "tag label")

-- Search
local list = { { scientificName = "Ardea alba" }, { scientificName = "Egretta thula" }, { scientificName = "Ardea herodias" } }
eq(#Keywords.search(list, "ardea", 10), 2, "prefix")
eq(Keywords.search(list, "thula", 10)[1].scientificName, "Egretta thula", "contains")
eq(#Keywords.search(list, "", 2), 2, "limit")
eq(Keywords.search({ { scientificName = "Haliaeetus leucocephalus", commonName = "Bald Eagle" } }, "bald", 5)[1].commonName, "Bald Eagle", "common name")

-- Keyword placement
local eagle = { scientificName = "Haliaeetus leucocephalus", commonName = "Bald Eagle" }
local function placed(entries, known, species, layout)
  local p = Keywords.place(Keywords.learnLayout(entries, known or {}), species, layout)
  return table.concat(p.path, "|"), table.concat(p.synonyms, "|")
end
local where, syn = placed({}, {}, eagle, "tree")
eq(where, "Species|Bald Eagle", "default tree")
eq(syn, "Haliaeetus leucocephalus", "scientific as synonym")
eq(placed({}, {}, eagle, "flat"), "Bald Eagle", "default flat")
eq(placed({}, {}, { scientificName = "Testus noname" }, "tree"), "Species|Testus noname", "no common name")

-- A taxonomy tree of common names: a same-genus sibling wins, else what all species keywords share.
local tree = {
  { path = { "Animals" } },
  { path = { "Animals", "Birds" } },
  { path = { "Animals", "Birds", "Herons" } },
  { path = { "Animals", "Birds", "Herons", "Great Blue Heron" } },
  { path = { "Animals", "Birds", "Raptors", "White-tailed Eagle" }, synonyms = { "Haliaeetus albicilla" } },
  { path = { "Animals", "Mammals", "Deer", "Moose" } },
}
local known = {
  { scientificName = "Ardea herodias", commonName = "Great Blue Heron" },
  { scientificName = "Alces alces", commonName = "Moose" },
}
eq(placed(tree, known, eagle), "Animals|Birds|Raptors|Bald Eagle", "beside its genus")
eq(placed(tree, known, { scientificName = "Ardea alba", commonName = "Great Egret" }), "Animals|Birds|Herons|Great Egret", "heron genus")
eq(placed(tree, known, { scientificName = "Vulpes vulpes", commonName = "Red Fox" }), "Animals|Red Fox", "shared start")
eq(placed(tree, known, { scientificName = "Alces alces", commonName = "Moose" }), "Animals|Mammals|Deer|Moose", "reuse existing")
eq(placed(tree, known, { scientificName = "Haliaeetus albicilla", commonName = "Sea Eagle" }), "Animals|Birds|Raptors|White-tailed Eagle", "reuse by synonym")

-- Scientific names under one parent: new ones go there, with the common name as synonym.
local sci = {
  { path = { "Species" } },
  { path = { "Species", "Ardea herodias" } },
  { path = { "Species", "Alces alces" } },
  { path = { "Places", "Yellowstone" } },
}
local w, s2 = placed(sci, {}, eagle)
eq(w, "Species|Haliaeetus leucocephalus", "scientific layout")
eq(s2, "Bald Eagle", "common as synonym")

-- Most species keywords under one parent wins over a stray one elsewhere.
local mostly = {
  { path = { "Wildlife", "Moose" } },
  { path = { "Wildlife", "Great Blue Heron" } },
  { path = { "Trip 2024", "Red Fox" } },
}
local foxKnown = { known[1], known[2], { scientificName = "Vulpes vulpes", commonName = "Red Fox" } }
eq(placed(mostly, foxKnown, eagle), "Wildlife|Bald Eagle", "majority parent")

-- Result rows
local answer = {
  suggestions = {
    { id = "a", scientific_name = "Haliaeetus leucocephalus", common_name = "Bald Eagle", confident = true, matchPercent = 92.4, newForLifeList = true },
    { id = "b", scientific_name = "Aquila chrysaetos", common_name = "Golden Eagle", matchPercent = 5 },
  },
}
local line, ticked = Suggestions.summary(answer)
eq(line, "Bald Eagle 92% (new for your life list)", "confident lifer")
eq(ticked, true, "confident is ticked")
answer.suggestions[1].newForLifeList = false
eq((Suggestions.summary(answer)), "Bald Eagle 92%", "already on life list")
answer.suggestions[1].confident = false
answer.suggestions[1].probably = { rank = "genus", name = "Haliaeetus" }
line, ticked = Suggestions.summary(answer)
eq(line, "Probably a Haliaeetus", "probably")
eq(ticked, false, "unsure is unticked")
answer.suggestions[1].probably.name = "Accipitridae"
eq((Suggestions.summary(answer)), "Probably an Accipitridae", "article")

-- Players named in a Sports photo: names only, written under the Players root.
local sports = { suggestions = {}, players = { { name = "Sam Lee" }, { name = "" }, { name = "Ana Ruiz" } } }
eq(table.concat(Suggestions.players(sports), ","), "Player|Sam Lee,Player|Ana Ruiz", "players as tags, blanks left out")
eq(Suggestions.playersLine(sports), "Players: Sam Lee, Ana Ruiz", "players line")
eq(Suggestions.playersLine({ players = { { name = "Sam Lee" } } }), "Player: Sam Lee", "one player")
eq(#Suggestions.players({ suggestions = {} }), 0, "no players field")
eq(table.concat(Keywords.forTag(Suggestions.players(sports)[1], "tree"), "|"), "Players|Sam Lee", "player keyword")
eq((Suggestions.summary({ suggestions = {}, notWildlife = { looksLike = "a car" } })), "No wildlife found", "no wildlife")
eq((Suggestions.summary({ suggestions = {} })), "No match", "no match")
eq(Suggestions.label(Suggestions.species(answer.suggestions[2])), "Golden Eagle 5%", "label")

-- A photo Lifer already has: its species leads, once, ahead of the ranking.
local known = {
  inLifer = { speciesId = "fox", scientificName = "Vulpes vulpes", commonName = "Red Fox", confirmed = true },
  suggestions = {
    { id = "swift", scientific_name = "Vulpes velox", common_name = "Swift Fox", matchPercent = 61 },
    { id = "fox", scientific_name = "Vulpes vulpes", common_name = "Red Fox", matchPercent = 34 },
  },
}
local choices = Suggestions.choices(known)
eq(#choices, 2, "in Lifer not listed twice")
eq(Suggestions.label(choices[1]), "Red Fox (in Lifer)", "in Lifer first")
eq(Suggestions.label(choices[2]), "Swift Fox 61%", "ranking after")
line, ticked = Suggestions.summary(known)
eq(line, "In Lifer: Red Fox", "in Lifer headline")
eq(ticked, true, "confirmed in Lifer is ticked")
known.inLifer.confirmed = false
eq(select(2, Suggestions.summary(known)), false, "only suggested in Lifer is not ticked")
eq(#Suggestions.choices({ suggestions = known.suggestions }), 2, "no Lifer record keeps the ranking")

local fromFolder = { suggestions = { { id = "fox", common_name = "Red Fox", source = "keyword_tag", confident = true } } }
eq((Suggestions.summary(fromFolder)), "Red Fox (from your folder or keyword)", "named by the user")

-- Hints from Lightroom.
local kw = Suggestions.keywordList(" Red Fox, Kits ,,Dunes ")
eq(#kw, 3, "keyword count")
eq(kw[1] .. "|" .. kw[2] .. "|" .. kw[3], "Red Fox|Kits|Dunes", "keywords trimmed")
eq(#Suggestions.keywordList(nil), 0, "no keywords")
eq(Suggestions.hasPlace({ lat = 1, lon = 2 }), true, "GPS is a place")
eq(Suggestions.hasPlace({ country = "Canada" }), true, "a country is a place")
eq(Suggestions.hasPlace({ state = "Ontario", keywords = { "Red Fox" } }), false, "a state alone isn't")
Suggestions.app = "Beaver"
eq(Suggestions.label(choices[1]), "Red Fox (in Beaver)", "row copy names the app that answers")
Suggestions.app = require("AppName")

-- Which app the plugin names. LiferApi imports Lightroom modules only inside its functions.
import = function() return {} end
local LiferApi = require("LiferApi")
eq(LiferApi.appNameFrom({ app = "lifer" }, true, "Beaver"), "Lifer", "Lifer answers here")
eq(LiferApi.appNameFrom({ app = "beaver" }, true, "Lifer"), "Beaver", "Beaver answers here")
eq(LiferApi.appNameFrom(nil, true, "Lifer"), "Lifer", "nothing answered: the stamp")
eq(LiferApi.appNameFrom({ app = "lifer" }, false, "Beaver"), "Beaver", "a server: the stamp")
eq(LiferApi.appNameFrom({ app = "other" }, true, "Lifer"), "Lifer", "an unknown build: the stamp")
eq(LiferApi.menuTitle("Identify.lua"), "Identify species with Lifer", "menu title from Info.lua")
eq(LiferApi.menuTitle("Connect.lua"), "Connect to Lifer", "connect title")

-- The repo's Info.lua is Lifer's stamp: today's exact name and titles.
local Info = require("Info")
eq(Info.LrPluginName, "Lifer", "plugin name")
local titles = {}
for i, item in ipairs(Info.LrLibraryMenuItems) do titles[i] = item.title end
eq(table.concat(titles, "|"),
  "Identify species with Lifer...|Tag selection with a Lifer species...|Send selection to Lifer...|Connect to Lifer...",
  "Lifer's menu titles")

-- Instance check: only two known, different ids are a change.
eq(LiferApi.instanceState("a", "a"), "same", "same library")
eq(LiferApi.instanceState("a", "b"), "changed", "another library")
eq(LiferApi.instanceState(nil, "b"), "unknown", "paired before the check")
eq(LiferApi.instanceState("a", nil), "unknown", "an older server or one still starting")

-- The publish service's file names and drives.
local Publish = require("PublishServiceProvider")
eq(Publish.fileName("/Volumes/Archive A/2024 Pictures/IMG_0001.CR3", nil, "JPG"), "IMG_0001-Edit.jpg", "an edit")
eq(Publish.fileName("C:\\Pictures\\IMG_0001.NEF", "Black and White", "tif"), "IMG_0001-Black and White.tif", "a virtual copy, Windows path")
eq(Publish.fileName("/p/IMG_0001.dng", " Crop: 8/10? ", "jpg"), "IMG_0001-Crop 810.jpg", "unsafe characters dropped")
eq(Publish.fileName("/p/IMG_0001.dng", "", "jpg", 2), "IMG_0001-Edit 2.jpg", "a taken name gets a number")
eq(Publish.fileName("/p/IMG_0001.dng", "Copy 1", "jpg", 3), "IMG_0001-Copy 1 3.jpg", "a taken copy name too")
eq(Publish.driveOf("/Volumes/Archive A/Lifer Originals/Edits"), "/Volumes/Archive A", "a mac drive")
eq(Publish.driveOf("D:\\Lifer Originals"), "D:\\", "a windows drive")
eq(Publish.driveOf("/Users/someone/Pictures/Lifer"), nil, "this computer's own disk")
-- Keep in step: what a feed page does to one photo's keywords.
local SyncApply = require("SyncApply")
local roots = { species = "Species", event = "Events", team = "Teams", player = "Players", place = "Places" }
local function paths(list)
  local out = {}
  for i, p in ipairs(list) do out[i] = table.concat(p, " > ") end
  return table.concat(out, "|")
end
local have = {
  { "Species", "Ardea herodias" },
  { "Events", "Old Day" },
  { "Birds", "heron" },
  { "Teams", "Lions" },
  { "dusk" },
}
local item = {
  keywords = {
    { kind = "species", value = "s1", name = "Ardea herodias" },
    { kind = "event", value = "e1", name = "Harbour Day" },
    { kind = "tag", value = "Team|Tigers", name = "Team|Tigers" },
    { kind = "tag", value = "heron", name = "heron" },
    { kind = "place", value = "Canada > Ontario > Marsh Trail", name = "Canada > Ontario > Marsh Trail" },
  },
  drop = {
    { kind = "event", value = "Old Day", name = "Old Day" },
    { kind = "tag", value = "Team|Lions", name = "Team|Lions" },
    { kind = "tag", value = "never there", name = "never there" },
  },
}
local plan = SyncApply.plan(have, item, "tree", roots)
eq(paths(plan.add), "Events > Harbour Day|Teams > Tigers|Places > Canada > Ontario > Marsh Trail", "adds what's missing")
eq(table.concat(plan.remove, ","), "2,4", "removes the dropped keywords only")
-- "dusk" was never sent by the app, so it stays; "heron" counts where the person keeps it.
eq(#SyncApply.plan(have, { keywords = { item.keywords[4] }, drop = {} }, "tree", roots).add, 0, "a tag kept elsewhere")
-- A plain tag of the same name under a root is not that tag.
local lions = SyncApply.plan(have, { keywords = {}, drop = { { kind = "tag", value = "Lions", name = "Lions" } } }, "tree", roots)
eq(#lions.remove, 0, "a team isn't a plain tag")
-- Renamed roots.
local renamed = { species = "Animals > Birds", event = "Shoots", team = "Clubs", player = "People", place = "Where" }
local moved = SyncApply.plan({ { "Shoots", "Old Day" } }, item, "tree", renamed)
eq(paths(moved.add), "Animals > Birds > Ardea herodias|Shoots > Harbour Day|Clubs > Tigers|heron|Where > Canada > Ontario > Marsh Trail",
  "under the renamed roots")
eq(table.concat(moved.remove, ","), "1", "the old event under the renamed root")
local flat = SyncApply.plan({}, item, "flat", roots)
eq(paths(flat.add), "Ardea herodias|Harbour Day|Tigers|heron|Marsh Trail", "flat")
-- Marks: 0 clears a rating, flags and labels name Lightroom's own values.
local marks = SyncApply.marks({ rating = 0, flag = "reject", label = "none", place = { country = "", state = "", name = "" } })
eq(#marks, 6, "rating, flag, label and three place fields")
eq(marks[1][2], nil, "rating cleared")
eq(marks[2][2], -1, "reject")
eq(#SyncApply.marks({ rating = 3 }), 1, "only what came")
eq(#SyncApply.written({ captureId = "c", keywords = {}, drop = { item.drop[1] } }, false).drop, 0, "skipped removals aren't reported")
local gps = SyncApply.marks({ gps = { latitude = 47.5, longitude = -122.25 } })
eq(gps[1][1], "gps", "gps key")
eq(gps[1][2].longitude, -122.25, "gps value")
eq(SyncApply.marks({ gps = "none" })[1][2], nil, "gps cleared")

-- Templated fields follow the app's write rules.
local tv = SyncApply.textValue
eq(tv("", { value = "Heron", rule = "fillEmpty" }), "Heron", "fill an empty field")
eq(tv("Mine", { value = "Heron", rule = "fillEmpty" }), nil, "fillEmpty leaves text alone")
eq(tv("Old", { value = "Heron", rule = "replace", own = "Old" }), "Heron", "replace the value sent last")
eq(tv("Mine", { value = "Heron", rule = "replace", own = "Old" }), nil, "replace leaves an edit alone")
eq(tv("Mine Old", { value = "Heron", rule = "append", own = "Old" }), "Mine Heron", "append swaps its own tail")
eq(tv("Mine", { value = "Heron", rule = "append" }), "Mine Heron", "append after the field's text")
eq(tv("Mine Heron", { value = "Heron", rule = "append" }), nil, "append once")
eq(tv("Someone", { value = "Me", rule = "overwrite" }), "Me", "overwrite")
eq(tv("Me", { value = "Me", rule = "overwrite" }), nil, "already there")
eq(SyncApply.written({ captureId = "c" }, true, { { key = "title", value = "T" } }).text[1].key, "title", "text reported")
eq(SyncApply.urlEncode("/Volumes/Archive A/Family Trips.lrcat"), "%2FVolumes%2FArchive%20A%2FFamily%20Trips.lrcat", "url")
-- New photos into Lightroom: only inside the catalogue's folders, filed beside their neighbours.
local folders = { "/Volumes/Archive A/2024 Pictures/", "D:\\Photos" }
eq(SyncApply.inFolders("/Volumes/Archive A/2024 Pictures/Ducks/IMG_2.jpg", folders), true, "inside a folder")
eq(SyncApply.inFolders("/volumes/archive a/2024 pictures/IMG_2.jpg", folders), true, "case blind")
eq(SyncApply.inFolders("d:\\photos\\IMG_3.jpg", folders), true, "windows")
eq(SyncApply.inFolders("/Volumes/Archive A/2024 Pictures Extra/IMG.jpg", folders), false, "a sibling folder")
eq(SyncApply.inFolders("/Volumes/Archive A/Family/IMG.jpg", folders), false, "outside")
eq(SyncApply.dirOf("/Volumes/Archive A/2024 Pictures/Ducks/IMG_2.jpg"), "/volumes/archive a/2024 pictures/ducks", "dir")
local counts = { [1] = { ["/a/ducks"] = 2 }, [2] = { ["/a/ducks"] = 5, ["/a/geese"] = 9 } }
eq(SyncApply.bestCollection("/a/ducks", { 1, 2 }, counts), 2, "most photos from that folder")
eq(SyncApply.bestCollection("/a/swans", { 1, 2 }, counts), nil, "no neighbours, no collection")
eq(SyncApply.libraryWork({ added = {}, trashed = {}, restored = {}, albumAdds = {}, albumRemoves = {} }), false, "nothing to do")
eq(SyncApply.libraryWork({ added = {}, restored = { {} } }), true, "a restore")
eq(SyncApply.doneLine(0, 0), "Nothing to change.", "done nothing")
eq(SyncApply.doneLine(2, 1), "2 photos brought up to date. 1 photo added to Lightroom.", "done both")
eq(SyncApply.doneLine(0, 3), "3 photos added to Lightroom.", "done adds")
-- A restore puts back what the person had, and never undoes a rejection of their own.
eq(SyncApply.restorePick(-1, 1), 1, "the pick comes back")
eq(SyncApply.restorePick(-1, nil), 0, "unknown before: unflagged")
eq(SyncApply.restorePick(-1, -1), nil, "their own rejection stays")
eq(SyncApply.restorePick(1, 0), nil, "changed in Lightroom since: left alone")
-- A catalogue that keeps the SDK's rules: writes only inside withWriteAccessDo, and a photo or
-- collection made there isn't usable until that gate returns. findPhotoByPath matches case unless told not to.
local function fakeCatalog(files)
  local cat = { photos = {}, collections = {}, sets = {}, pending = {}, inGate = false, nextId = 1 }
  local function usable(o) assert(not cat.pending[o], "used before its gate returned") end
  local function newPhoto(path)
    local photo = { path = path, pick = 0, uuid = "uuid-" .. path }
    function photo:getRawMetadata(key)
      usable(self)
      return ({ path = self.path, uuid = self.uuid, pickStatus = self.pick })[key]
    end
    function photo:setRawMetadata(key, value) assert(cat.inGate); usable(self); if key == "pickStatus" then self.pick = value end end
    cat.photos[#cat.photos + 1] = photo
    return photo
  end
  for _, f in ipairs(files) do newPhoto(f) end
  local function newCollection(name, parent)
    local c = { name = name, parent = parent, members = {}, localIdentifier = cat.nextId }
    cat.nextId = cat.nextId + 1
    function c:addPhotos(list) assert(cat.inGate); usable(self); for _, p in ipairs(list) do usable(p); self.members[p] = true end end
    function c:removePhotos(list) assert(cat.inGate); usable(self); for _, p in ipairs(list) do self.members[p] = nil end end
    function c:getName() return self.name end
    function c:setName(n) assert(cat.inGate); usable(self); self.name = n end
    function c:type() return "LrCollection" end
    function c:isSmartCollection() return false end
    function c:getPhotos() local out = {}; for p in pairs(self.members) do out[#out + 1] = p end; return out end
    return c
  end
  function cat:getFolders() return { { getPath = function() return "/Vol/Pics" end } } end
  function cat:getChildCollections() return {} end
  function cat:getChildCollectionSets() return self.sets end
  function cat:findPhotoByPath(path, caseSensitive)
    for _, p in ipairs(self.photos) do
      if p.path == path or (caseSensitive == false and p.path:lower() == path:lower()) then
        if not self.pending[p] then return p end
      end
    end
  end
  function cat:addPhoto(path)
    assert(self.inGate)
    for _, p in ipairs(self.photos) do assert(p.path:lower() ~= path:lower(), "already in the catalogue") end
    local p = newPhoto(path)
    self.pending[p] = true
    return p
  end
  function cat:createCollectionSet(name, parent, prior)
    assert(self.inGate)
    for _, s in ipairs(self.sets) do if s.name == name then return s end end
    local s = { name = name, localIdentifier = self.nextId }
    self.nextId = self.nextId + 1
    function s:getName() return self.name end
    function s:setName(n) assert(cat.inGate); self.name = n end
    function s:getChildCollections() return {} end
    function s:getChildCollectionSets() return {} end
    self.sets[#self.sets + 1] = s
    return s
  end
  function cat:createCollection(name, parent, prior)
    assert(self.inGate)
    for _, c in ipairs(self.collections) do if c.name == name and c.parent == parent then return c end end
    local c = newCollection(name, parent)
    self.collections[#self.collections + 1] = c
    self.pending[c] = true
    return c
  end
  function cat:getCollectionByLocalIdentifier(id)
    for _, c in ipairs(self.collections) do if c.localIdentifier == id and not self.pending[c] then return c end end
  end
  function cat:batchGetRawMetadata(photos, keys)
    local out = {}
    for _, p in ipairs(photos) do out[p] = { path = p.path } end
    return out
  end
  function cat:withWriteAccessDo(_, fn)
    self.inGate = true
    local ok, err = pcall(fn)
    self.inGate = false
    self.pending = {}
    assert(ok, err)
    return "executed"
  end
  return cat
end

-- Runs one library round against `pages` (each GET answer in turn); returns the posts sent back.
local function libraryRound(cat, pages)
  local posts, i = {}, 0
  package.loaded.LiferApi = {
    call = function(method, _, body)
      if method == "POST" then posts[#posts + 1] = body; return { ok = true } end
      i = i + 1
      return pages[i] or { keepInStep = true }
    end,
  }
  _G.import = function(name) assert(name == "LrTasks"); return { pcall = pcall } end
  local total, err = SyncApply.library(cat, "/Vol/Cat.lrcat", "App")
  assert(total, err)
  return posts, total
end

do
  local cat = fakeCatalog({ "/Vol/Pics/Ducks/IMG_1.JPG", "/Vol/Pics/Ducks/IMG_2.jpg" })
  local posts, total = libraryRound(cat, { {
    keepInStep = true, deletedCollection = "Deleted in App", albumSet = "App",
    added = {
      { captureId = "a", path = "/Vol/Pics/Ducks/img_1.jpg", collections = {} },
      { captureId = "b", path = "/Vol/Pics/Ducks/IMG_3.jpg", collections = {} },
    },
    trashed = { { captureId = "t", path = "/Vol/Pics/Ducks/IMG_2.jpg" } },
    restored = {},
    albumAdds = { { captureId = "b", path = "/Vol/Pics/Ducks/IMG_3.jpg", albumId = "al", name = "Ducks" } },
    albumRemoves = {},
  } })
  eq(total, 2, "both photos reported")
  eq(#cat.photos, 3, "the one already there, in another case, isn't added again")
  eq(posts[1].added[1].path, "/Vol/Pics/Ducks/IMG_1.JPG", "the catalogue's own path is reported")
  eq(cat.photos[2].pick, -1, "trashed photo rejected")
  local deleted, ducks
  for _, c in ipairs(cat.collections) do
    if c.name == "Deleted in App" then deleted = c elseif c.name == "Ducks" then ducks = c end
  end
  eq(deleted.members[cat.photos[2]], true, "into Deleted in, made the same round")
  eq(ducks.members[cat.photos[3]], true, "a new photo into a new album collection, the same round")
  eq(posts[1].albums[1].collection, ducks.localIdentifier, "the collection's id goes back")

  -- The album was renamed: its collection is found by id and renamed, not made again.
  local before = #cat.collections
  posts = libraryRound(cat, { {
    keepInStep = true, deletedCollection = "Deleted in App", albumSet = "App",
    added = {}, trashed = {}, restored = {}, albumAdds = {},
    albumRemoves = { { captureId = "b", path = "/Vol/Pics/Ducks/IMG_3.jpg", albumId = "al", name = "Harbour Ducks",
      collection = ducks.localIdentifier } },
  } })
  eq(#cat.collections, before, "no new collection")
  eq(ducks.name, "Harbour Ducks", "renamed")
  eq(ducks.members[cat.photos[3]], nil, "taken off")
  local set = cat.sets[1]
  eq(posts[1].albumSetCollection, set.localIdentifier, "the set's id goes back")

  -- The set was renamed in the app, with no album changes: the same set is renamed.
  posts = libraryRound(cat, { {
    keepInStep = true, deletedCollection = "Deleted in App", albumSet = "Shared albums",
    albumSetCollection = set.localIdentifier,
    added = {}, trashed = {}, restored = {}, albumAdds = {}, albumRemoves = {},
  } })
  eq(#cat.sets, 1, "no new set")
  eq(set.name, "Shared albums", "set renamed")
  eq(posts[1].albumSetCollection, set.localIdentifier, "and its id reported")

  -- Lightroom refuses the rename: one round, not every round the app keeps asking.
  function set:setName() error("name taken") end
  local page = {
    keepInStep = true, deletedCollection = "Deleted in App", albumSet = "Taken",
    albumSetCollection = set.localIdentifier,
    added = {}, trashed = {}, restored = {}, albumAdds = {}, albumRemoves = {},
  }
  local gets = 0
  package.loaded.LiferApi.call = function(method)
    if method == "GET" then gets = gets + 1; return page end
    return { ok = true }
  end
  SyncApply.library(cat, "/Vol/Cat.lrcat", "App")
  eq(set.name, "Shared albums", "the old name stays")
  eq(gets, 1, "a refused rename stops after one round")
end
print("ok")
