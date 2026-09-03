/* eslint-env node */

const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { scanVendorOpportunities } = require("../node-ui/vendor-scan")

const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-vendor-scan-"))
try {
  const dataDir = path.join(root, "data")
  const staticDir = path.join(root, "static")
  fs.mkdirSync(path.join(dataDir, "realm-auctions"), { recursive: true })
  fs.mkdirSync(staticDir, { recursive: true })
  fs.writeFileSync(
    path.join(staticDir, "vendor_prices.json"),
    JSON.stringify({ 1951: 100000, 1952: 200000 })
  )
  fs.writeFileSync(
    path.join(staticDir, "item_names.json"),
    JSON.stringify({
      1951: "Blackwater Cutlass",
      1952: "Realm Profit Fixture",
    })
  )
  for (const filename of [
    "vendor_price_formula.json",
    "bonuses.json",
    "vendor_item_level_data.json",
  ]) {
    fs.writeFileSync(path.join(staticDir, filename), "{}")
  }
  fs.writeFileSync(
    path.join(dataDir, "realm-auctions", "NA-1136.json"),
    JSON.stringify({
      pulledAt: "2026-09-01T18:00:00Z",
      auctions: [
        {
          item: { id: 1951 },
          buyout: 50000,
          quantity: 1,
          aaa_first_seen_at: "2026-09-01T17:00:00Z",
        },
        { item: { id: 1951 }, buyout: 90000, quantity: 1 },
      ],
    })
  )

  const result = scanVendorOpportunities({
    region: "NA",
    realms: { Daggerspine: 1136 },
    dataDir,
    staticDir,
    minUnitProfitCopper: 20000,
    minRealmProfitCopper: 40000,
  })
  assert.strictEqual(result.totalMatches, 1)
  assert.strictEqual(result.results[0].itemName, "Blackwater Cutlass")
  assert.strictEqual(result.results[0].unitBuyout, 50000)
  assert.strictEqual(result.results[0].totalProfit, 50000)
  assert.strictEqual(result.results[0].realmProfit, 50000)

  fs.writeFileSync(
    path.join(dataDir, "realm-auctions", "NA-1136.json"),
    JSON.stringify({
      pulledAt: "2026-09-01T19:00:00Z",
      auctions: [
        {
          item: { id: 1952 },
          buyout: 1000000,
          quantity: 10,
        },
      ],
    })
  )
  const realmTotalResult = scanVendorOpportunities({
    region: "NA",
    realms: { Daggerspine: 1136 },
    dataDir,
    staticDir,
    minUnitProfitCopper: 100000,
    minRealmProfitCopper: 1000000,
  })
  assert.strictEqual(realmTotalResult.totalMatches, 1)
  assert.strictEqual(realmTotalResult.results[0].quantity, 10)
  assert.strictEqual(realmTotalResult.results[0].totalProfit, 1000000)
  assert.strictEqual(realmTotalResult.results[0].realmProfit, 1000000)

  const aboveRealmTotalResult = scanVendorOpportunities({
    region: "NA",
    realms: { Daggerspine: 1136 },
    dataDir,
    staticDir,
    minUnitProfitCopper: 100000,
    minRealmProfitCopper: 1000001,
  })
  assert.strictEqual(aboveRealmTotalResult.totalMatches, 0)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log("Vendor scan tests passed")
