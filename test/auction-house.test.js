/* eslint-env node */

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { queryAuctionHouse } = require("../node-ui/auction-house")

const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-auction-house-"))
const dataDir = path.join(root, "data")
const staticDir = path.join(root, "static")
const auctionsDir = path.join(dataDir, "realm-auctions")
const tsmDir = path.join(dataDir, "tsm-market-cache")
fs.mkdirSync(auctionsDir, { recursive: true })
fs.mkdirSync(tsmDir, { recursive: true })
fs.mkdirSync(staticDir, { recursive: true })

fs.writeFileSync(
  path.join(staticDir, "item_names.json"),
  JSON.stringify({ 100: "Cloth Chest", 200: "Test Pet Cage" })
)
fs.writeFileSync(path.join(staticDir, "pet_names.json"), "{}")
fs.writeFileSync(path.join(staticDir, "vendor_item_level_data.json"), "{}")
fs.writeFileSync(
  path.join(staticDir, "ilvl_items.json"),
  JSON.stringify({
    100: {
      itemID: 100,
      itemName: "Cloth Chest",
      item_class: 4,
      item_subclass: 1,
    },
    200: {
      itemID: 200,
      itemName: "Test Pet Cage",
      item_class: 15,
      item_subclass: 0,
    },
  })
)
fs.writeFileSync(
  path.join(auctionsDir, "NA-1.json"),
  JSON.stringify({
    pulledAt: "2026-09-03T12:00:00Z",
    auctions: [
      { id: 1, item: { id: 100 }, buyout: 100000, quantity: 1 },
      { id: 2, item: { id: 200 }, unit_price: 5000, quantity: 3 },
    ],
  })
)
fs.writeFileSync(
  path.join(auctionsDir, "NA-2.json"),
  JSON.stringify({
    pulledAt: "2026-09-03T12:00:00Z",
    auctions: [{ id: 3, item: { id: 100 }, buyout: 300000, quantity: 1 }],
  })
)
const csvHeader = "itemId,name,marketValue,minBuyout,recent,historical,updatedAt\n"
fs.writeFileSync(
  path.join(tsmDir, "public-data-tradeskillmaster-com-retail-us-realm-alpha-items-csv.csv"),
  `${csvHeader}100,Cloth Chest,400000,100000,0,0,2026-09-03\n`
)
fs.writeFileSync(
  path.join(tsmDir, "public-data-tradeskillmaster-com-retail-us-realm-beta-items-csv.csv"),
  `${csvHeader}100,Cloth Chest,500000,300000,0,0,2026-09-03\n`
)
fs.writeFileSync(
  path.join(tsmDir, "public-data-tradeskillmaster-com-retail-us-region-items-csv.csv"),
  "itemId,name,marketValue,historical,avgSalePrice,saleRate,soldPerDay,updatedAt\n100,Cloth Chest,450000,0,0,0.2,2,2026-09-03\n"
)

const shoppingLists = {
  schema: 1,
  lists: [
    {
      id: "cheap-misc",
      name: "Cheap misc",
      rules: [
        { id: "pet", kind: "item", itemId: 200, maxBuyoutCopper: 6000 },
      ],
    },
    {
      id: "chests",
      name: "Chests",
      rules: [
        { id: "chest", kind: "item", itemId: 100, maxBuyoutCopper: 150000 },
      ],
    },
  ],
}

try {
  const args = {
    region: "NA",
    realms: { Alpha: 1, Beta: 2 },
    dataDir,
    staticDir,
    shoppingLists,
    limit: 100,
  }
  const full = queryAuctionHouse(args)
  assert.equal(full.totalMatches, 3)
  const chest = full.rows.find(
    (row) => row.itemId === 100 && row.connectedRealmId === 1
  )
  assert.equal(chest.currentLow, 100000)
  assert.equal(chest.currentMean, 200000)
  assert.equal(chest.currentMedian, 200000)
  assert.equal(chest.currentHigh, 300000)
  assert.equal(chest.marketValue, 500000)
  assert.equal(chest.saleRate, 0.2)

  const cloth = queryAuctionHouse({
    ...args,
    filters: { classId: 4, subclassId: 1, maxBuyoutCopper: 200000 },
  })
  assert.equal(cloth.reusedIndex, true)
  assert.deepEqual(cloth.rows.map((row) => row.itemId), [100])

  const combinedLists = queryAuctionHouse({
    ...args,
    selectedListIds: ["cheap-misc", "chests"],
  })
  assert.deepEqual(
    combinedLists.rows.map((row) => [row.itemId, row.connectedRealmId]),
    [
      [200, 1],
      [100, 1],
    ]
  )

  const market = queryAuctionHouse({
    ...args,
    logic: "market",
    filters: { minDiscountPercent: 50, minSaleRate: 0.1 },
  })
  assert.deepEqual(market.rows.map((row) => row.itemId), [100])
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log("Auction House tests passed")
