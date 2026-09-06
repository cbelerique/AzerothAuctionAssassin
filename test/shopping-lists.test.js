/* eslint-env node */

const assert = require("node:assert/strict")
const {
  migrateLegacyShoppingLists,
  normalizeShoppingLists,
  selectedRuleMatcher,
} = require("../node-ui/shopping-lists")

const migrated = migrateLegacyShoppingLists(
  { 100: 50000 },
  [{ petID: 22, price: 1000000 }]
)
assert.deepEqual(
  migrated.lists.map((list) => list.name),
  ["Imported Shopping List", "Imported Pet List"]
)
assert.equal(migrated.lists[0].rules[0].maxBuyoutCopper, 50000)
assert.equal(migrated.lists[1].rules[0].petSpeciesId, 22)

const lists = normalizeShoppingLists({
  lists: [
    {
      id: "pets",
      name: "Pets under 100g",
      rules: [
        { kind: "pet", petSpeciesId: 22, maxBuyoutCopper: 1000000 },
      ],
    },
    {
      id: "cloth",
      name: "Specific chest",
      rules: [
        { kind: "item", itemId: 100, maxBuyoutCopper: 50000000 },
      ],
    },
  ],
})
const matches = selectedRuleMatcher(lists, ["pets", "cloth"])
assert.equal(matches({ item: { id: 82800, pet_species_id: 22 } }, 999999), true)
assert.equal(matches({ item: { id: 82800, pet_species_id: 22 } }, 1000001), false)
assert.equal(matches({ item: { id: 100 } }, 49999999), true)
assert.equal(matches({ item: { id: 100 } }, 50000001), false)
assert.equal(matches({ item: { id: 200 } }, 1), false)

console.log("Shopping list tests passed")
