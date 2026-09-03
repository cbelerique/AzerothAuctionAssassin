/* eslint-env node */

const fs = require("fs")
const path = require("path")
const {
  catalogFilters,
  catalogItem,
  loadItemCatalog,
} = require("./item-catalog")
const { groupSavedRealms, localAuctionMinimums } = require("./tsm-market")

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function mean(values) {
  return values.length
    ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
    : 0
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

function browseCurrentMarket({
  region,
  realms,
  dataDir,
  staticDir,
  query = "",
  classId = null,
  subclassId = null,
  limit = 500,
}) {
  const groups = groupSavedRealms(realms)
  const itemNames = readJson(path.join(staticDir, "item_names.json"), {})
  const catalog = loadItemCatalog(dataDir, staticDir)
  const groupedItems = new Map()
  let scannedRealms = 0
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
    for (const current of localAuctionMinimums(cache).values()) {
      const name = itemNames[String(current.itemId)] || `Item ${current.itemId}`
      const metadata = catalogItem(catalog, current.itemId, name)
      const key = String(current.itemId)
      const entry = groupedItems.get(key) || {
        itemId: current.itemId,
        itemName: metadata.name || name,
        classId: metadata.classId,
        className: metadata.className,
        subclassId: metadata.subclassId,
        subclassName: metadata.subclassName,
        realms: [],
      }
      entry.realms.push({
        realmId: group.connectedRealmId,
        realmNames: group.names,
        price: current.minBuyout,
        quantityAtLow: current.quantityAtMin,
        totalQuantity: current.totalQuantity,
        pulledAt: String(cache.pulledAt || ""),
      })
      groupedItems.set(key, entry)
    }
  }

  const normalizedQuery = String(query || "")
    .trim()
    .toLowerCase()
  const wantedClass = classId === "" || classId == null ? null : Number(classId)
  const wantedSubclass =
    subclassId === "" || subclassId == null ? null : Number(subclassId)
  const rows = []
  for (const item of groupedItems.values()) {
    if (
      normalizedQuery &&
      !`${item.itemId} ${item.itemName}`.toLowerCase().includes(normalizedQuery)
    ) {
      continue
    }
    if (wantedClass != null && item.classId !== wantedClass) continue
    if (wantedSubclass != null && item.subclassId !== wantedSubclass) continue
    const prices = item.realms.map((realm) => realm.price).filter(Boolean)
    if (!prices.length) continue
    item.realms.sort((left, right) => left.price - right.price)
    rows.push({
      ...item,
      realmCount: prices.length,
      low: Math.min(...prices),
      mean: mean(prices),
      median: median(prices),
      high: Math.max(...prices),
      bestRealm: item.realms[0]?.realmNames || [],
      totalQuantity: item.realms.reduce(
        (sum, realm) => sum + Number(realm.totalQuantity || 0),
        0
      ),
    })
  }
  rows.sort((left, right) => left.itemName.localeCompare(right.itemName))
  const cappedLimit = Math.max(1, Math.min(2000, Number(limit) || 500))
  return {
    region,
    scannedRealms,
    totalItems: groupedItems.size,
    totalMatches: rows.length,
    rows: rows.slice(0, cappedLimit),
    catalogCoverage: {
      classified: Array.from(groupedItems.values()).filter(
        (item) => item.classId != null
      ).length,
      total: groupedItems.size,
    },
    filters: catalogFilters(catalog),
    generatedAt: new Date().toISOString(),
  }
}

module.exports = { browseCurrentMarket, mean, median }
