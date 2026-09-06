const assert = require("node:assert/strict")

const {
  isFeedPollingWindow,
  latestBlizzardUpdateTime,
} = require("../node-ui/feed-monitor")

const minute = 60 * 1000
const updated = Date.parse("2026-09-03T20:40:00Z")

assert.equal(isFeedPollingWindow(updated + 58 * minute, updated), false)
assert.equal(isFeedPollingWindow(updated + 59 * minute, updated), true)
assert.equal(isFeedPollingWindow(updated + 60.5 * minute, updated), true)
assert.equal(isFeedPollingWindow(updated + 61.5 * minute, updated), false)
assert.equal(isFeedPollingWindow(updated + 119 * minute, updated), true)
assert.equal(isFeedPollingWindow(updated, 0), true)

assert.equal(
  latestBlizzardUpdateTime(
    {
      old: {
        source: "Blizzard AH",
        region: "NA",
        lastUploadTimeRaw: "2026-09-03T19:40:00Z",
      },
      current: {
        source: "Blizzard AH",
        region: "NA",
        lastUploadTimeRaw: "2026-09-03T20:40:00Z",
      },
      tsm: {
        source: "TSM",
        region: "NA",
        lastUploadTimeRaw: "2026-09-03T21:00:00Z",
      },
      eu: {
        source: "Blizzard AH",
        region: "EU",
        lastUploadTimeRaw: "2026-09-03T22:00:00Z",
      },
    },
    "NA"
  ),
  updated
)

console.log("Feed monitor tests passed")
