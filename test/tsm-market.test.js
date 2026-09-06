/* eslint-env node */

const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const {
  findCsvItem,
  groupSavedRealms,
  localAuctionStats,
  parseCsvLine,
  realmSlug,
  scanSavedShoppingList,
} = require("../node-ui/tsm-market")

assert.deepStrictEqual(parseCsvLine('123,"Sword, Very Sharp",100'), [
  "123",
  "Sword, Very Sharp",
  "100",
])
assert.deepStrictEqual(parseCsvLine('1,"A ""Quoted"" Name",2'), [
  "1",
  'A "Quoted" Name',
  "2",
])

const row = findCsvItem(
  'itemId,name,marketValue,updatedAt\n1951,"Blackwater, Cutlass",1371811,2026-08-31T10:11:30Z\n',
  1951
)
assert.strictEqual(row.name, "Blackwater, Cutlass")
assert.strictEqual(row.marketValue, "1371811")

assert.strictEqual(realmSlug("Quel'Thalas"), "quelthalas")
assert.strictEqual(realmSlug("Azjol-Nerub"), "azjol-nerub")

assert.deepStrictEqual(
  groupSavedRealms({ Daggerspine: 1136, Aegwynn: 1136, Proudmoore: 5 }),
  [
    { connectedRealmId: 5, names: ["Proudmoore"] },
    { connectedRealmId: 1136, names: ["Aegwynn", "Daggerspine"] },
  ]
)

const auctionStats = localAuctionStats(
  {
    pulledAt: "2026-09-01T00:00:00Z",
    auctions: [
      { item: { id: 1951 }, buyout: 30000, quantity: 3 },
      { item: { id: 1951 }, buyout: 10000, quantity: 1 },
      { item: { id: 9999 }, buyout: 1, quantity: 1 },
    ],
  },
  1951
)
assert.strictEqual(auctionStats.minBuyout, 10000)
assert.strictEqual(auctionStats.quantityAtMin, 4)
assert.strictEqual(auctionStats.totalQuantity, 4)

const shoppingDataDir = fs.mkdtempSync(
  path.join(os.tmpdir(), "aaa-shopping-list-test-")
)
try {
  const auctionDir = path.join(shoppingDataDir, "realm-auctions")
  fs.mkdirSync(auctionDir)
  fs.writeFileSync(
    path.join(auctionDir, "NA-1136.json"),
    JSON.stringify({
      pulledAt: "2026-09-01T00:00:00Z",
      auctions: [
        {
          item: { id: 1951 },
          buyout: 30000,
          quantity: 1,
          aaa_first_seen_at: "2026-08-31T23:00:00Z",
        },
        { item: { id: 1951 }, buyout: 30000, quantity: 1 },
        { item: { id: 1951 }, buyout: 60000, quantity: 1 },
        {
          item: {
            id: 82800,
            pet_species_id: 39,
            pet_level: 25,
            pet_quality_id: 3,
            pet_breed_id: 4,
          },
          buyout: 40000,
          quantity: 1,
        },
      ],
    })
  )
  const realms = { Daggerspine: 1136 }
  const itemResults = scanSavedShoppingList({
    region: "NA",
    realms,
    dataDir: shoppingDataDir,
    desiredItems: { 1951: 5 },
    mode: "items",
  })
  assert.strictEqual(itemResults.totalMatches, 1)
  assert.strictEqual(itemResults.results[0].buyout, 30000)
  assert.strictEqual(itemResults.results[0].targetPrice, 50000)
  assert.strictEqual(itemResults.results[0].quantityAtMin, 2)
  assert.strictEqual(itemResults.results[0].totalQuantity, 2)

  const petResults = scanSavedShoppingList({
    region: "NA",
    realms,
    dataDir: shoppingDataDir,
    petRules: [
      {
        petID: 39,
        price: 5,
        minLevel: 25,
        minQuality: 3,
        excludeBreeds: [],
      },
    ],
    mode: "pets",
  })
  assert.strictEqual(petResults.totalMatches, 1)
  assert.strictEqual(petResults.results[0].petId, 39)
  assert.strictEqual(petResults.results[0].buyout, 40000)
} finally {
  fs.rmSync(shoppingDataDir, { recursive: true, force: true })
}

console.log("TSM market tests passed")
