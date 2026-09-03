#!/usr/bin/env node

/* eslint-env node */

const fs = require("node:fs")
const path = require("node:path")

const inputPath = process.argv[2]
const outputPath = path.resolve(
  process.argv[3] ||
    path.join(__dirname, "..", "StaticData", "vendor_prices.json")
)

if (!inputPath) {
  console.error(
    "Usage: node scripts/import-vendor-price-grabber.js <grabber.txt> [vendor_prices.json]"
  )
  process.exit(1)
}

const source = fs.readFileSync(path.resolve(inputPath), "utf8")
const recordPattern = /\["([^"\r\n]+)"\]\s*=\s*\{([\s\S]*?)\r?\n\},/g
const prices = {}
let parsedRecords = 0
let match

while ((match = recordPattern.exec(source))) {
  const body = match[2]
  const itemIDMatch = /\["itemID"\]\s*=\s*(\d+)/.exec(body)
  const sellPriceMatch = /\["sellPrice"\]\s*=\s*(\d+)/.exec(body)
  if (!itemIDMatch || !sellPriceMatch) continue

  parsedRecords += 1
  const itemID = Number(itemIDMatch[1])
  const sellPrice = Number(sellPriceMatch[1])
  if (!Number.isSafeInteger(itemID) || itemID <= 0) continue
  if (!Number.isSafeInteger(sellPrice) || sellPrice <= 0) continue

  if (prices[itemID] !== undefined && prices[itemID] !== sellPrice) {
    throw new Error(
      `Conflicting sell prices for item ${itemID}: ${prices[itemID]} and ${sellPrice}`
    )
  }
  prices[itemID] = sellPrice
}

if (!parsedRecords) throw new Error("No VendorPriceGrabber records were found")

const ordered = Object.fromEntries(
  Object.entries(prices).sort(([left], [right]) => Number(left) - Number(right))
)
fs.mkdirSync(path.dirname(outputPath), { recursive: true })
fs.writeFileSync(outputPath, `${JSON.stringify(ordered, null, 2)}\n`)
console.log(
  `Imported ${Object.keys(
    ordered
  ).length.toLocaleString()} positive vendor prices from ${parsedRecords.toLocaleString()} records to ${outputPath}`
)
