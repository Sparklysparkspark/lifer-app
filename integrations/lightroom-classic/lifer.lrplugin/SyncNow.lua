local LrTasks = import "LrTasks"
local SyncApply = require "SyncApply"

LrTasks.startAsyncTask(function() SyncApply.round(true) end)
