/* eslint-env node */

const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const {
  annotateAuctionFirstSeen,
  classifySnapshotTransition,
  getRateDetails,
  updateRealmSaleHistory,
} = require("../node-ui/realm-sale-tracker")

const annotated = annotateAuctionFirstSeen(
  {
    pulledAt: "2026-09-01T00:00:00Z",
    auctions: [
      {
        id: 1,
        item: { id: 100 },
        aaa_first_seen_at: "2026-08-31T22:00:00Z",
      },
      { id: 2, item: { id: 200 } },
    ],
  },
  {
    pulledAt: "2026-09-01T01:00:00Z",
    auctions: [
      { id: 1, item: { id: 100 } },
      { id: 2, item: { id: 200 } },
      { id: 3, item: { id: 300 } },
    ],
  }
)
assert.strictEqual(
  annotated.auctions[0].aaa_first_seen_at,
  "2026-08-31T22:00:00Z"
)
assert.strictEqual(
  annotated.auctions[1].aaa_first_seen_at,
  "2026-09-01T00:00:00Z"
)
assert.strictEqual(
  annotated.auctions[2].aaa_first_seen_at,
  "2026-09-01T01:00:00Z"
)

const previous = {
  pulledAt: "2026-09-01T00:00:00Z",
  auctions: [
    { id: 1, item: { id: 100 }, buyout: 10000, quantity: 1, time_left: "LONG" },
    {
      id: 2,
      item: { id: 200 },
      buyout: 20000,
      quantity: 1,
      time_left: "SHORT",
    },
    { id: 3, item: { id: 300 }, buyout: 30000, quantity: 1, time_left: "LONG" },
    {
      id: 4,
      item: { id: 400 },
      buyout: 40000,
      quantity: 1,
      time_left: "MEDIUM",
    },
    {
      id: 5,
      item: { id: 500 },
      buyout: 50000,
      quantity: 1,
      time_left: "VERY_LONG",
    },
  ],
}
const current = {
  pulledAt: "2026-09-01T01:00:00Z",
  auctions: [
    {
      id: 30,
      item: { id: 300 },
      buyout: 30000,
      quantity: 1,
      time_left: "VERY_LONG",
    },
    { id: 5, item: { id: 500 }, buyout: 50000, quantity: 1, time_left: "LONG" },
  ],
}

const transition = classifySnapshotTransition(previous, current)
assert.strictEqual(transition.reliableInterval, true)
assert.deepStrictEqual(
  Object.fromEntries(
    transition.events.map((event) => [event.itemId, event.classification])
  ),
  {
    100: "likelySold",
    200: "likelyExpired",
    300: "relisted",
    400: "ambiguous",
  }
)

const rate = getRateDetails({ likelySold: 8, likelyExpired: 2, relisted: 3 })
assert.strictEqual(rate.observedRate, 0.8)
assert.strictEqual(rate.sampleSize, 10)
assert.strictEqual(rate.usable, true)
assert.strictEqual(rate.confidence, "low")

const historyDir = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-sale-history-"))
try {
  const historyPath = path.join(historyDir, "history.json")
  updateRealmSaleHistory({
    historyPath,
    region: "NA",
    connectedRealmId: 1136,
    realmNames: ["Daggerspine"],
    previousCache: previous,
    currentCache: current,
  })
  const history = JSON.parse(fs.readFileSync(historyPath, "utf8"))
  const realm = history.realms["NA:1136"]
  assert.deepStrictEqual(realm.realmNames, ["Daggerspine"])
  assert.strictEqual(
    realm.daily["2026-09-01"].items["100"].likelySoldQuantity,
    1
  )
  assert.strictEqual(realm.daily["2026-09-01"].items["200"].likelyExpired, 1)
} finally {
  fs.rmSync(historyDir, { recursive: true, force: true })
}

console.log("Realm sale tracker tests passed")
