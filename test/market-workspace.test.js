/* eslint-env node */

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const {
  defaultAlertScenarios,
  normalizeAlertScenarios,
} = require("../node-ui/alert-scenarios")
const { browseCurrentMarket } = require("../node-ui/market-browser")
const {
  captureMarketMetrics,
  compactSamples,
  getItemDashboard,
  summarizeSamples,
  weekdaySalesForItem,
} = require("../node-ui/market-metrics")

const scenarios = defaultAlertScenarios({ MARKET_SCAN_ALERTS_ENABLED: true })
assert.equal(scenarios[0].type, "market")
assert.equal(scenarios[0].minDiscountPercent, 50)
assert.equal(scenarios[1].type, "shopping")
assert.equal(scenarios[1].minDiscountPercent, 20)
assert.deepEqual(
  normalizeAlertScenarios([
    {
      id: "custom",
      type: "market",
      minDiscountPercent: 50,
      itemDiscountOverrides: { 19019: 20, bad: 10, 1: 120 },
    },
  ])[0].itemDiscountOverrides,
  { 19019: 20 }
)

const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-market-workspace-"))
const dataDir = path.join(root, "data")
const staticDir = path.join(root, "static")
fs.mkdirSync(path.join(dataDir, "realm-auctions"), { recursive: true })
fs.mkdirSync(staticDir, { recursive: true })
fs.writeFileSync(
  path.join(staticDir, "item_names.json"),
  JSON.stringify({ 100: "Test Sword", 200: "Test Cloth" })
)
fs.writeFileSync(
  path.join(staticDir, "ilvl_items.json"),
  JSON.stringify({
    100: {
      itemID: 100,
      itemName: "Test Sword",
      item_class: 2,
      item_subclass: 7,
    },
    200: {
      itemID: 200,
      itemName: "Test Cloth",
      item_class: 7,
      item_subclass: 5,
    },
  })
)
fs.writeFileSync(
  path.join(dataDir, "realm-auctions", "NA-1.json"),
  JSON.stringify({
    pulledAt: "2026-09-03T12:00:00Z",
    auctions: [
      { item: { id: 100 }, buyout: 10000, quantity: 1 },
      { item: { id: 200 }, unit_price: 500, quantity: 10 },
    ],
  })
)
fs.writeFileSync(
  path.join(dataDir, "realm-auctions", "NA-2.json"),
  JSON.stringify({
    pulledAt: "2026-09-03T12:00:00Z",
    auctions: [
      { item: { id: 100 }, buyout: 30000, quantity: 1 },
      { item: { id: 200 }, unit_price: 700, quantity: 10 },
    ],
  })
)

try {
  const result = browseCurrentMarket({
    region: "NA",
    realms: { Alpha: 1, Beta: 2 },
    dataDir,
    staticDir,
  })
  const sword = result.rows.find((row) => row.itemId === 100)
  assert.equal(sword.low, 10000)
  assert.equal(sword.mean, 20000)
  assert.equal(sword.median, 20000)
  assert.equal(sword.high, 30000)
  assert.equal(sword.realmCount, 2)
  assert.deepEqual(sword.bestRealm, ["Alpha"])

  const filtered = browseCurrentMarket({
    region: "NA",
    realms: { Alpha: 1, Beta: 2 },
    dataDir,
    staticDir,
    classId: 2,
    subclassId: 7,
  })
  assert.deepEqual(
    filtered.rows.map((row) => row.itemId),
    [100]
  )

  const captured = captureMarketMetrics({
    dataDir,
    region: "NA",
    realms: { Alpha: 1, Beta: 2 },
    itemIds: [100, 200],
    now: new Date("2026-09-03T12:00:00Z"),
  })
  assert.equal(captured.tracked, 2)
  assert.equal(captured.recorded, 4)
  const capturedHistory = JSON.parse(
    fs.readFileSync(path.join(dataDir, "market-metrics.json"), "utf8")
  )
  assert.equal(capturedHistory.series["NA:1:100"].samples[0].currentLow, 10000)
  assert.equal(capturedHistory.series["NA:2:200"].samples[0].currentLow, 700)
  const unchangedCapture = captureMarketMetrics({
    dataDir,
    region: "NA",
    realms: { Alpha: 1, Beta: 2 },
    itemIds: [100, 200],
    now: new Date("2026-09-03T13:00:00Z"),
  })
  assert.equal(unchangedCapture.skipped, true)
  assert.equal(unchangedCapture.recorded, 0)

  const now = new Date("2026-09-03T12:00:00Z").getTime()
  const summary = summarizeSamples(
    [
      { at: "2026-09-03T10:00:00Z", marketValue: 100 },
      { at: "2026-09-03T11:00:00Z", marketValue: 300 },
    ],
    now,
    1
  )
  assert.equal(summary.average, 200)
  assert.equal(summary.low, 100)
  assert.equal(summary.high, 300)
  assert.equal(summary.samples, 2)

  const compacted = compactSamples(
    [
      { at: "2026-07-01T10:00:00Z", marketValue: 100 },
      { at: "2026-07-01T11:00:00Z", marketValue: 300 },
    ],
    now
  )
  assert.equal(compacted.length, 1)
  assert.equal(compacted[0].aggregateAverage, 200)
  assert.equal(compacted[0].aggregateLow, 100)
  assert.equal(compacted[0].aggregateHigh, 300)
  assert.equal(compacted[0].aggregateCount, 2)

  const weekdays = weekdaySalesForItem(
    {
      realms: {
        "NA:1": {
          daily: {
            "2026-08-31": {
              items: { 100: { likelySold: 2, likelySoldQuantity: 4 } },
            },
            "2026-09-01": {
              items: { 100: { likelySold: 1, likelySoldQuantity: 1 } },
            },
          },
        },
      },
    },
    "NA",
    100
  )
  assert.equal(weekdays[0].name, "Monday")
  assert.equal(weekdays[0].quantity, 4)

  fs.writeFileSync(
    path.join(dataDir, "market-metrics.json"),
    JSON.stringify({
      schema: 1,
      series: {
        "NA:1:100": {
          region: "NA",
          connectedRealmId: 1,
          realmNames: ["Alpha"],
          itemId: 100,
          samples: [{ at: new Date().toISOString(), marketValue: 12345 }],
        },
      },
    })
  )
  fs.writeFileSync(
    path.join(dataDir, "realm-sale-history.json"),
    JSON.stringify({ realms: {} })
  )
  const dashboard = getItemDashboard({
    dataDir,
    staticDir,
    region: "NA",
    itemId: 100,
  })
  assert.equal(dashboard.itemName, "Test Sword")
  assert.equal(dashboard.windows.length, 8)
  assert.equal(dashboard.windows[0].average, 12345)
  assert.equal(dashboard.realms[0].realmNames[0], "Alpha")
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log("Market workspace tests passed")
