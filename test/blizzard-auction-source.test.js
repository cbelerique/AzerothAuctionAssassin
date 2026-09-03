const assert = require("node:assert/strict")

const {
  auctionSourceUrl,
  commoditySourceForRegion,
  resolveAuctionSource,
} = require("../node-ui/blizzard-auction-source")

const naCommodities = resolveAuctionSource({
  region: "NA",
  connectedRealmId: -1,
})
assert.equal(naCommodities.isCommodity, true)
assert.equal(naCommodities.displayName, "NA Commodities")
assert.equal(naCommodities.tableName, "NA_retail_commodityListings")
assert.equal(
  auctionSourceUrl(naCommodities),
  "https://us.api.blizzard.com/data/wow/auctions/commodities?namespace=dynamic-us&locale=en_US"
)

const euCommodities = resolveAuctionSource({
  region: "EU",
  connectedRealmId: -2,
})
assert.equal(euCommodities.isCommodity, true)
assert.equal(commoditySourceForRegion("EU").id, -2)

assert.equal(
  resolveAuctionSource({ region: "NA", connectedRealmId: -2 }),
  null,
  "a region must not accept the other region's commodity ID"
)
assert.equal(
  resolveAuctionSource({ region: "NACLASSIC", connectedRealmId: -1 }),
  null,
  "classic regions do not have the retail commodity endpoint"
)

const realm = resolveAuctionSource({
  region: "NA",
  connectedRealmId: 1136,
  realmName: "Daggerspine",
})
assert.equal(realm.isCommodity, false)
assert.match(auctionSourceUrl(realm), /connected-realm\/1136\/auctions/)

console.log("blizzard-auction-source tests passed")
