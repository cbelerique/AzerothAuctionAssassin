/* eslint-env node, es6 */

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const formula = require("../StaticData/vendor_price_formula.json")
const itemLevelData = require("../StaticData/vendor_item_level_data.json")
const {
  calculateItemLevel,
  calculateVendorPriceItemLevel,
  hasItemLevelOperation,
} = require("../node-ui/item-level-resolver")
const {
  VendorPriceService,
  buildVendorInstanceSignature,
  calculateFormulaVendorPrice,
  calculateVendorProfit,
  classifyAuctionVariant,
  resolveAuctionQuality,
} = require("../node-ui/vendor-pricing")

const BLEACHED_BONE_CLUB = {
  item: {
    id: 159545,
    bonus_lists: [6655, 1714],
    modifiers: [
      { type: 28, value: 189 },
      { type: 9, value: 75 },
    ],
  },
}

const tests = []
function test(name, callback) {
  tests.push([name, callback])
}

test("instance signatures are stable regardless of API array order", () => {
  const reordered = {
    item: {
      id: 159545,
      bonus_lists: [1714, 6655],
      modifiers: [...BLEACHED_BONE_CLUB.item.modifiers].reverse(),
    },
  }
  assert.equal(
    buildVendorInstanceSignature(BLEACHED_BONE_CLUB),
    buildVendorInstanceSignature(reordered)
  )
})

test("level-70 Bleached Bone Club fixture vendors for 20g 37s 5c", () => {
  assert.equal(
    calculateFormulaVendorPrice(formula, BLEACHED_BONE_CLUB, 67),
    203705
  )
})

test("calculated prices persist across service instances", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-vendor-cache-"))
  try {
    const cachePath = path.join(tempDir, "vendor-price-cache.json")
    const options = {
      basePrices: { 159545: 792999 },
      formula,
      cachePath,
      cacheDataVersion: "fixture-v1",
    }
    const first = new VendorPriceService({
      ...options,
      resolveItemLevel: () => 67,
      classifyVariant: () => "calculate",
    })
    assert.deepEqual(first.getQuote(BLEACHED_BONE_CLUB).source, "calculated")
    first.flush()

    const second = new VendorPriceService({
      ...options,
      formula: {},
      classifyVariant: () => "calculate",
      resolveItemLevel: () => {
        throw new Error("persistent cache was not used")
      },
    })
    const quote = second.getQuote(BLEACHED_BONE_CLUB)
    assert.equal(quote.price, 203705)
    assert.equal(quote.source, "persistent-cache")
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test("unresolvable scaled items return Unknown instead of the base price", () => {
  const service = new VendorPriceService({
    basePrices: { 159545: 792999 },
    formula: {},
    resolveItemLevel: () => null,
    classifyVariant: () => "calculate",
  })
  assert.deepEqual(service.getQuote(BLEACHED_BONE_CLUB), {
    price: null,
    source: "unknown",
    reason: "unresolved-variant",
    itemLevel: null,
    signature: "159545|b:1714,6655|m:9:75,28:189",
  })
})

test("explicitly unsupported variants are Unknown before consulting cache", () => {
  const service = new VendorPriceService({
    basePrices: { 258962: 88978 },
    formula,
    classifyVariant: () => "unknown",
  })
  assert.deepEqual(
    service.getQuote({
      item: {
        id: 258962,
        bonus_lists: [13900],
        modifiers: [{ type: 9, value: 90 }],
      },
    }),
    {
      price: null,
      source: "unknown",
      reason: "unsupported-scaling-era",
    }
  )
})

test("Tarnished Dawnlit scaling bonuses retain static vendor pricing", () => {
  assert.equal(
    classifyAuctionVariant(
      {
        item: {
          id: 258962,
          bonus_lists: [13900],
          modifiers: [{ type: 9, value: 90 }],
        },
      },
      {
        13900: {
          dropLevelCurve: { curveId: 109495, squishEra: 2 },
          requiredLevelCurve: { curve: 115477, val: 0 },
        },
      }
    ),
    "static"
  )
})

test("quality bonuses change the vendor-price quality factor", () => {
  const auction = {
    item: {
      id: 258962,
      bonus_lists: [13730, 6652],
      modifiers: [{ type: 9, value: 90 }],
    },
  }
  const quality = resolveAuctionQuality(auction, {
    13730: { quality: 3 },
  })
  assert.equal(quality, 3)
  assert.equal(
    calculateFormulaVendorPrice(formula, auction, 198, quality),
    601512
  )
})

test("suffixes without pricing operations retain the static price", () => {
  const service = new VendorPriceService({
    basePrices: { 15226: 63401 },
    formula,
    classifyVariant: () => "static",
  })
  assert.equal(
    service.getPrice({ item: { id: 15226, bonus_lists: [1690] } }),
    63401
  )
})

test("vendor profit does not subtract the AH resale deposit", () => {
  assert.deepEqual(calculateVendorProfit(10000, 2, 5000), {
    depositRate: 0.6,
    totalDeposit: 12000,
    totalProfit: 15000,
    totalVendorValue: 20000,
    unitProfit: 7500,
  })
})

test("a 10g vendor buy price produces a 6g AH deposit", () => {
  assert.equal(calculateVendorProfit(100000, 1, 0).totalDeposit, 60000)
})

test("AH deposit rounds up to a whole copper", () => {
  assert.equal(calculateVendorProfit(1, 1, 0).totalDeposit, 1)
})

test("item-level-71 Distressed Jerkin vendors for 6g 68s 55c", () => {
  assert.equal(
    calculateFormulaVendorPrice(formula, { item: { id: 220315 } }, 71),
    66855
  )
})

test("legacy Blackwater Cutlass scaling is rejected instead of mispriced", () => {
  assert.equal(
    classifyAuctionVariant(
      {
        item: {
          id: 1951,
          bonus_lists: [6710],
          modifiers: [{ type: 9, value: 90 }],
        },
      },
      {
        6710: {
          dropLevelCurve: { curveId: 6243, offset: 3, squishEra: 0 },
        },
      }
    ),
    "unknown"
  )
})

test("incomplete raw item-level curves are rejected instead of using a static price", () => {
  assert.equal(
    classifyAuctionVariant(
      { item: { id: 220315, bonus_lists: [10350] } },
      { 10350: { curveId: 71401, ilevel: "362 @plvl 50" } }
    ),
    "unknown"
  )
})

test("auction modifiers resolve Distressed Jerkin to item level 71", () => {
  const auction = {
    item: {
      id: 220315,
      bonus_lists: [10350],
      modifiers: [
        { type: 9, value: 72 },
        { type: 28, value: 2894 },
      ],
    },
  }
  assert.equal(hasItemLevelOperation(itemLevelData, auction), true)
  assert.equal(calculateItemLevel(itemLevelData, auction), 71)
  assert.equal(
    calculateFormulaVendorPrice(
      formula,
      auction,
      calculateItemLevel(itemLevelData, auction)
    ),
    66855
  )
})

test("legacy scaled Demon Blade displays level 74 but vendors for 9c", () => {
  const auction = {
    item: {
      id: 15246,
      context: 22,
      bonus_lists: [6655, 1705],
      modifiers: [
        { type: 9, value: 90 },
        { type: 28, value: 2872 },
      ],
    },
  }
  const displayItemLevel = calculateItemLevel(itemLevelData, auction)
  const priceItemLevel = calculateVendorPriceItemLevel(
    itemLevelData,
    auction,
    displayItemLevel
  )
  assert.equal(displayItemLevel, 74)
  assert.equal(priceItemLevel, 1)
  assert.equal(calculateFormulaVendorPrice(formula, auction, priceItemLevel), 9)
})

test("scaled Frayed Strap displays level 159 but vendors for 6g 42s 34c", () => {
  const auction = {
    item: {
      id: 258879,
      bonus_lists: [13611],
      modifiers: [
        { type: 9, value: 85 },
        { type: 28, value: 3322 },
      ],
    },
  }
  const displayItemLevel = calculateItemLevel(itemLevelData, auction)
  const priceItemLevel = calculateVendorPriceItemLevel(
    itemLevelData,
    auction,
    displayItemLevel
  )
  assert.equal(displayItemLevel, 159)
  assert.equal(priceItemLevel, 120)
  assert.equal(
    calculateFormulaVendorPrice(formula, auction, priceItemLevel),
    64234
  )
})

test("server-side Carver variant keeps its 2g 43s 41c static vendor price", () => {
  const auction = {
    item: {
      id: 258945,
      bonus_lists: [13730, 6652],
      modifiers: [
        { type: 9, value: 90 },
        { type: 28, value: 3321 },
      ],
    },
  }
  const service = new VendorPriceService({
    basePrices: { 258945: 24341 },
    formula,
    resolveItemLevel: (item) => calculateItemLevel(itemLevelData, item),
    classifyVariant: (item) =>
      classifyAuctionVariant(item, { 6652: { serverside: true } }),
  })
  assert.deepEqual(service.getQuote(auction), {
    price: 24341,
    source: "static",
    itemLevel: 198,
    signature: "258945|b:6652,13730|m:9:90,28:3321",
    reason: "non-pricing-variant",
  })
})

test("Tarnished Dawnlit scaling family keeps static vendor prices", () => {
  const fixtures = [
    [258944, 24252],
    [258950, 23011],
    [258952, 23189],
    [258959, 29759],
  ]
  for (const [itemID, price] of fixtures) {
    const auction = {
      item: {
        id: itemID,
        bonus_lists: [13900],
        modifiers: [
          { type: 9, value: 90 },
          { type: 28, value: 3321 },
        ],
      },
    }
    const service = new VendorPriceService({
      basePrices: { [itemID]: price },
      formula,
      resolveItemLevel: (item) => calculateItemLevel(itemLevelData, item),
      classifyVariant: (item) =>
        classifyAuctionVariant(item, {
          13900: { requiredLevelCurve: { curve: 115477, val: 0 } },
        }),
    })
    assert.equal(service.getQuote(auction).price, price)
  }
})

let failures = 0
for (const [name, callback] of tests) {
  try {
    callback()
    console.log(`PASS ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${name}`)
    console.error(error)
  }
}
if (failures) process.exitCode = 1
