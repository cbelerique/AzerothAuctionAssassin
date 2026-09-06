/* eslint-env node */

const assert = require("node:assert/strict")
const {
  entryFromText,
  parseAuctionatorGroups,
  parsePlainTsmGroups,
  parseShoppingListImport,
} = require("../node-ui/shopping-list-import")

assert.deepEqual(
  entryFromText(
    "|cffa335ee|Hitem:1951::::::::80:::::|h[Blackwater Cutlass]|h|r"
  ),
  { kind: "item", itemId: 1951, name: "Blackwater Cutlass" }
)
assert.deepEqual(entryFromText("i:220315"), {
  kind: "item",
  itemId: 220315,
  name: "",
})
assert.deepEqual(entryFromText('"Frayed Strap";;0;0;0;0'), {
  kind: "item",
  itemId: 0,
  name: "Frayed Strap",
})

const auctionator = parseAuctionatorGroups(`
*** Cloth Armor
Frayed Strap
i:1951

*** Pets
p:39:25:3:6
`)
assert.deepEqual(
  auctionator.map((group) => [group.name, group.entries.length]),
  [
    ["Cloth Armor", 2],
    ["Pets", 1],
  ]
)
assert.equal(auctionator[1].entries[0].petSpeciesId, 39)

const modernAuctionator = parseAuctionatorGroups(
  'Ore/Herb\\^"Mycobloom"\\^"Blessing Blossom"\\^i:210930'
)
assert.equal(modernAuctionator[0].name, "Ore/Herb")
assert.deepEqual(
  modernAuctionator[0].entries.map((entry) => entry.name || entry.itemId),
  ["Mycobloom", "Blessing Blossom", 210930]
)

const tsm = parsePlainTsmGroups("i:1951,i:220315,p:39:25:3:6,i:1951")
assert.equal(tsm[0].entries.length, 3)
assert.equal(tsm[0].entries[2].kind, "pet")

assert.equal(
  parseShoppingListImport("*** Weapons\nBlackwater Cutlass", "auto").source,
  "auctionator"
)
assert.equal(
  parseShoppingListImport('Materials^"Bismuth"^"Mycobloom"', "auto").source,
  "auctionator"
)
assert.equal(parseShoppingListImport("i:1951,i:220315", "auto").source, "tsm")
assert.throws(() => parseShoppingListImport("", "auto"), /Paste a TSM/)

console.log("Shopping list import tests passed")
