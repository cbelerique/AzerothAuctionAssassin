const assert = require("node:assert/strict")

const { formatEmbedForTelegram } = require("../node-ui/telegram-format")

const formatted = formatEmbedForTelegram({
  title: "EU VENDOR PROFIT FOUND!",
  description: "1 new finding; showing the top 1.",
  fields: [
    {
      name: "Frayed Strap",
      value: [
        "Realm: Daggerspine",
        "Buy: 2g 0s 0c",
        "Vendor Buy: 6g 42s 34c",
        "Count at this price: 3",
        "[Wowhead](https://www.wowhead.com/item=12345) · [Market data](https://saddlebagexchange.com/wow/item-data/12345)",
      ].join("\n"),
    },
  ],
})

assert.match(
  formatted,
  /<a href="https:\/\/www\.wowhead\.com\/item=12345">Wowhead<\/a>/
)
assert.match(
  formatted,
  /<a href="https:\/\/saddlebagexchange\.com\/wow\/item-data\/12345">Market data<\/a>/
)
assert.doesNotMatch(formatted, /\[Wowhead\]\(/)
assert.match(formatted, /Realm: Daggerspine/)
assert.match(formatted, /Count at this price: 3/)

const compactedLegacyVendor = formatEmbedForTelegram({
  title: "NA VENDOR PROFIT FOUND!",
  description: "region: NA\nrealmID: 1136\nrealmNames: Daggerspine",
  fields: [
    {
      name: "Blackwater Cutlass",
      value: [
        "`itemID:` 1951",
        "`quantity:` 2",
        "`vendor_unit_price:` 53g 21s 43c",
        "`unit_buy_price:` 10g 0s 0c",
        "`total_profit:` 86g 42s 86c",
      ].join("\n"),
    },
  ],
})

assert.match(compactedLegacyVendor, /Realm: Daggerspine/)
assert.match(compactedLegacyVendor, /Buy: 10g 0s 0c/)
assert.match(compactedLegacyVendor, /Vendor Buy: 53g 21s 43c/)
assert.match(compactedLegacyVendor, /Count at this price: 2/)
assert.doesNotMatch(compactedLegacyVendor, /total_profit/)
assert.match(
  compactedLegacyVendor,
  /<a href="https:\/\/www\.wowhead\.com\/item=1951">Wowhead<\/a>/
)

const vendorRealmSummary = formatEmbedForTelegram({
  title: "NA VENDORING REQUIREMENTS MET",
  description:
    "Your vendoring requirements were met for 2 realms:\n• Daggerspine\n• Proudmoore",
  fields: [],
})

assert.match(vendorRealmSummary, /Daggerspine/)
assert.match(vendorRealmSummary, /Proudmoore/)
assert.doesNotMatch(vendorRealmSummary, /Buy:|Vendor Buy:|Count at this price:/)

console.log("telegram-format tests passed")
