/* eslint-env node */

const fs = require("fs")
const path = require("path")
const {
  VendorPriceService,
  calculateVendorProfit,
  hasStaticVendorPricingBonus,
  resolveAuctionQuality,
} = require("./vendor-pricing")
const {
  calculateItemLevel,
  calculateVendorPriceItemLevel,
  hasItemLevelOperation,
} = require("./item-level-resolver")
const { groupSavedRealms } = require("./tsm-market")

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function createVendorPriceService(dataDir, staticDir) {
  const basePrices = readJson(path.join(staticDir, "vendor_prices.json"), {})
  const formulaPath = path.join(staticDir, "vendor_price_formula.json")
  const formula = readJson(formulaPath, {})
  const itemLevelData = readJson(
    path.join(staticDir, "vendor_item_level_data.json"),
    null
  )
  const bonuses = readJson(path.join(staticDir, "bonuses.json"), {})
  let cacheDataVersion = "missing"
  try {
    const stat = fs.statSync(formulaPath)
    cacheDataVersion = `${stat.size}:${Math.trunc(stat.mtimeMs)}`
  } catch {
    // A missing formula leaves variant prices unresolved.
  }
  const service = new VendorPriceService({
    basePrices,
    formula,
    cachePath: path.join(dataDir, "vendor-price-cache.json"),
    cacheDataVersion,
    resolveItemLevel: (auction) => calculateItemLevel(itemLevelData, auction),
    resolveVendorPriceItemLevel: (auction, displayItemLevel) =>
      calculateVendorPriceItemLevel(itemLevelData, auction, displayItemLevel),
    classifyVariant: (auction) => {
      if (hasStaticVendorPricingBonus(auction, bonuses)) return "static"
      return hasItemLevelOperation(itemLevelData, auction)
        ? "calculate"
        : "static"
    },
    resolveQuality: (auction) => resolveAuctionQuality(auction, bonuses),
  })
  return { bonuses, service }
}

function vendorItemName(auction, itemNames, bonuses) {
  const itemId = Number(auction?.item?.id)
  const baseName = itemNames[itemId] || `Item ${itemId}`
  const suffix = (auction?.item?.bonus_lists || [])
    .map((id) => bonuses[Number(id)]?.name)
    .find((name) => /^of\s+/i.test(String(name || "").trim()))
  return suffix ? `${baseName} ${String(suffix).trim()}` : baseName
}

function scanVendorOpportunities({
  region,
  realms,
  dataDir,
  staticDir,
  minUnitProfitCopper = 0,
  minRealmProfitCopper = 0,
  limit = 1000,
}) {
  const groups = groupSavedRealms(realms)
  if (!groups.length)
    throw new Error(`No saved ${region} realms are available.`)
  const itemNames = readJson(path.join(staticDir, "item_names.json"), {})
  const { bonuses, service } = createVendorPriceService(dataDir, staticDir)
  const results = []
  let scannedRealms = 0
  let skippedUnknownVariants = 0

  for (const group of groups) {
    const cache = readJson(
      path.join(
        dataDir,
        "realm-auctions",
        `${region}-${group.connectedRealmId}.json`
      ),
      null
    )
    if (!cache) continue
    scannedRealms += 1
    const opportunities = new Map()
    for (const auction of Array.isArray(cache.auctions) ? cache.auctions : []) {
      const itemId = Number(auction?.item?.id)
      if (!Number.isSafeInteger(itemId) || itemId <= 0) continue
      const quote = service.getQuote(auction)
      if (quote.price == null) {
        if (quote.reason !== "missing-base-price") skippedUnknownVariants += 1
        continue
      }
      const quantity = Math.max(1, Math.trunc(Number(auction.quantity) || 1))
      const unitPrice = Number(auction.unit_price)
      const buyout = Number(auction.buyout)
      const totalPurchase =
        Number.isFinite(unitPrice) && unitPrice > 0
          ? Math.trunc(unitPrice) * quantity
          : Number.isFinite(buyout) && buyout > 0
          ? Math.trunc(buyout)
          : null
      if (totalPurchase == null) continue
      const profit = calculateVendorProfit(quote.price, quantity, totalPurchase)
      if (
        !profit ||
        profit.totalProfit <= 0 ||
        profit.unitProfit < Number(minUnitProfitCopper || 0)
      ) {
        continue
      }
      const unitBuyout = Math.floor(totalPurchase / quantity)
      const key = [
        itemId,
        quote.itemLevel ?? "base",
        quote.price,
        quote.signature || "static",
        unitBuyout,
      ].join(":")
      const current = opportunities.get(key) || {
        itemId,
        itemName: vendorItemName(auction, itemNames, bonuses),
        realmId: group.connectedRealmId,
        realmNames: group.names,
        itemLevel: quote.itemLevel ?? null,
        vendorUnitPrice: quote.price,
        unitBuyout,
        quantity: 0,
        lotCount: 0,
        totalPurchase: 0,
        totalVendorValue: 0,
        totalProfit: 0,
        firstSeenAt: "",
        ahPulledAt: String(cache.pulledAt || ""),
      }
      current.quantity += quantity
      current.lotCount += 1
      current.totalPurchase += totalPurchase
      current.totalVendorValue += profit.totalVendorValue
      current.totalProfit += profit.totalProfit
      const firstSeenAt = String(auction.aaa_first_seen_at || "")
      if (
        firstSeenAt &&
        (!current.firstSeenAt ||
          new Date(firstSeenAt).getTime() <
            new Date(current.firstSeenAt).getTime())
      ) {
        current.firstSeenAt = firstSeenAt
      }
      opportunities.set(key, current)
    }
    const realmProfit = Array.from(opportunities.values()).reduce(
      (sum, row) => sum + row.totalProfit,
      0
    )
    if (realmProfit >= Number(minRealmProfitCopper || 0)) {
      for (const row of opportunities.values()) {
        results.push({ ...row, realmProfit })
      }
    }
  }
  service.flush()
  results.sort(
    (left, right) =>
      right.totalProfit - left.totalProfit || left.unitBuyout - right.unitBuyout
  )
  return {
    region,
    scannedRealms,
    totalMatches: results.length,
    results: results.slice(
      0,
      Math.max(1, Math.min(1000, Number(limit) || 200))
    ),
    skippedUnknownVariants,
    generatedAt: new Date().toISOString(),
  }
}

module.exports = {
  createVendorPriceService,
  scanVendorOpportunities,
  vendorItemName,
}
