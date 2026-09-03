/* eslint-env node */

const fs = require("fs")
const path = require("path")
const { catalogItem, loadItemCatalog } = require("./item-catalog")
const {
  groupSavedRealms,
  localAuctionMinimums,
  normalizeMarketItem,
  parseCsvLine,
  realmSlug,
} = require("./tsm-market")

const METRIC_WINDOWS = [
  ["24 hours", 1],
  ["3 days", 3],
  ["7 days", 7],
  ["14 days", 14],
  ["30 days", 30],
  ["90 days", 90],
  ["6 months", 183],
  ["12 months", 365],
]

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporaryPath, JSON.stringify(data))
  fs.renameSync(temporaryPath, filePath)
}

function metricHistoryPath(dataDir) {
  return path.join(dataDir, "market-metrics.json")
}

function trackedItemsPath(dataDir) {
  return path.join(dataDir, "tracked-market-items.json")
}

function metricStatePath(dataDir) {
  return path.join(dataDir, "market-metrics-state.json")
}

function trackMarketItems(dataDir, itemIds) {
  const current = readJson(trackedItemsPath(dataDir), { schema: 1, items: [] })
  const items = new Set((current.items || []).map(Number))
  const originalSize = items.size
  for (const raw of itemIds || []) {
    const itemId = Number(raw)
    if (Number.isSafeInteger(itemId) && itemId > 0) items.add(itemId)
  }
  const saved = { schema: 1, items: Array.from(items).sort((a, b) => a - b) }
  if (
    items.size !== originalSize ||
    !fs.existsSync(trackedItemsPath(dataDir))
  ) {
    writeJson(trackedItemsPath(dataDir), saved)
  }
  return saved.items
}

function realmTsmCachePath(dataDir, region, realmNames) {
  const regionSlug = String(region).toLowerCase() === "na" ? "us" : "eu"
  for (const realmName of realmNames) {
    const slug = realmSlug(realmName)
    const filename = `public-data-tradeskillmaster-com-retail-${regionSlug}-realm-${slug}-items-csv.csv`
    const filePath = path.join(dataDir, "tsm-market-cache", filename)
    if (fs.existsSync(filePath)) return filePath
  }
  return ""
}

function realmTsmCache(dataDir, region, realmNames) {
  const filePath = realmTsmCachePath(dataDir, region, realmNames)
  if (!filePath) return ""
  try {
    return fs.readFileSync(filePath, "utf8")
  } catch {
    return ""
  }
}

function sourceFileSignature(filePath) {
  try {
    const stat = fs.statSync(filePath)
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`
  } catch {
    return "missing"
  }
}

function marketSourceSignature(dataDir, region, groups) {
  const sources = [`tracked:${sourceFileSignature(trackedItemsPath(dataDir))}`]
  for (const group of groups) {
    const auctionPath = path.join(
      dataDir,
      "realm-auctions",
      `${region}-${group.connectedRealmId}.json`
    )
    const tsmPath = realmTsmCachePath(dataDir, region, group.names)
    sources.push(
      `${group.connectedRealmId}:ah:${sourceFileSignature(auctionPath)}`,
      `${group.connectedRealmId}:tsm:${sourceFileSignature(tsmPath)}`
    )
  }
  return sources.join("|")
}

function sampleValue(sample) {
  return Number(
    sample.aggregateAverage || sample.marketValue || sample.currentLow || 0
  )
}

function sampleLow(sample) {
  return Number(sample.aggregateLow || sampleValue(sample))
}

function sampleHigh(sample) {
  return Number(sample.aggregateHigh || sampleValue(sample))
}

function sampleCount(sample) {
  return Math.max(1, Number(sample.aggregateCount || 1))
}

function parseRealmMarketCsv(csvText) {
  const lines = String(csvText || "").split("\n")
  if (lines.length < 2) return new Map()
  const headers = parseCsvLine(lines[0])
  const output = new Map()
  for (let index = 1; index < lines.length; index += 1) {
    if (!lines[index]?.trim()) continue
    const values = parseCsvLine(lines[index])
    const raw = {}
    headers.forEach((header, column) => {
      raw[header] = values[column] ?? ""
    })
    const item = normalizeMarketItem(raw)
    if (Number.isSafeInteger(item?.itemId) && item.itemId > 0) {
      output.set(item.itemId, item)
    }
  }
  return output
}

function compactSamples(samples, nowMs) {
  const hourlyCutoff = nowMs - 32 * 24 * 60 * 60 * 1000
  const recent = []
  const daily = new Map()
  for (const sample of samples) {
    const timestamp = new Date(sample.at).getTime()
    if (!Number.isFinite(timestamp)) continue
    if (timestamp >= hourlyCutoff) {
      recent.push(sample)
      continue
    }
    const date = String(sample.at).slice(0, 10)
    const value = sampleValue(sample)
    if (!date || !value) continue
    const count = sampleCount(sample)
    const current = daily.get(date) || {
      weightedTotal: 0,
      count: 0,
      low: Number.POSITIVE_INFINITY,
      high: 0,
    }
    current.weightedTotal += value * count
    current.count += count
    current.low = Math.min(current.low, sampleLow(sample))
    current.high = Math.max(current.high, sampleHigh(sample))
    daily.set(date, current)
  }
  const rolled = Array.from(daily, ([date, entry]) => ({
    at: `${date}T12:00:00.000Z`,
    aggregateAverage: Math.round(entry.weightedTotal / entry.count),
    aggregateLow: entry.low,
    aggregateHigh: entry.high,
    aggregateCount: entry.count,
  }))
  return [...rolled, ...recent].sort((left, right) =>
    String(left.at).localeCompare(String(right.at))
  )
}

function summarizeSamples(samples, nowMs, days) {
  const cutoff = nowMs - days * 24 * 60 * 60 * 1000
  const matching = samples.filter((sample) => {
    const timestamp = new Date(sample.at).getTime()
    return (
      Number.isFinite(timestamp) &&
      timestamp >= cutoff &&
      sampleValue(sample) > 0
    )
  })
  const values = matching.map(sampleValue)
  const count = matching.reduce((sum, sample) => sum + sampleCount(sample), 0)
  const weightedTotal = matching.reduce(
    (sum, sample) => sum + sampleValue(sample) * sampleCount(sample),
    0
  )
  return {
    label:
      METRIC_WINDOWS.find((entry) => entry[1] === days)?.[0] || `${days} days`,
    average: count ? Math.round(weightedTotal / count) : null,
    low: values.length ? Math.min(...matching.map(sampleLow)) : null,
    high: values.length ? Math.max(...matching.map(sampleHigh)) : null,
    samples: count,
    firstSampleAt: matching[0]?.at || "",
    lastSampleAt: matching.length ? matching[matching.length - 1].at : "",
  }
}

function captureMarketMetrics({
  dataDir,
  region,
  realms,
  itemIds,
  now = new Date(),
}) {
  const tracked = trackMarketItems(dataDir, itemIds)
  const groups = groupSavedRealms(realms)
  const statePath = metricStatePath(dataDir)
  const metricState = readJson(statePath, { schema: 1, regions: {} })
  metricState.schema = 1
  metricState.regions ||= {}
  const sourceSignature = marketSourceSignature(dataDir, region, groups)
  if (
    fs.existsSync(metricHistoryPath(dataDir)) &&
    metricState.regions[region]?.sourceSignature === sourceSignature
  ) {
    return {
      tracked: tracked.length,
      recorded: 0,
      updatedAt: metricState.regions[region].updatedAt || "",
      skipped: true,
    }
  }
  const historyPath = metricHistoryPath(dataDir)
  const history = readJson(historyPath, { schema: 1, series: {} })
  history.schema = 1
  history.series ||= {}
  const at = now.toISOString()
  const hourKey = at.slice(0, 13)
  let recorded = 0
  for (const group of groups) {
    const cache = readJson(
      path.join(
        dataDir,
        "realm-auctions",
        `${region}-${group.connectedRealmId}.json`
      ),
      null
    )
    const currentItems = localAuctionMinimums(cache)
    const tsmCsv = realmTsmCache(dataDir, region, group.names)
    const tsmItems = parseRealmMarketCsv(tsmCsv)
    for (const itemId of tracked) {
      const current = currentItems.get(itemId) || {
        minBuyout: 0,
        quantityAtMin: 0,
        totalQuantity: 0,
      }
      const tsm = tsmItems.get(itemId)
      if (!current.minBuyout && !tsm?.marketValue) continue
      const key = `${region}:${group.connectedRealmId}:${itemId}`
      const series = history.series[key] || {
        region,
        connectedRealmId: group.connectedRealmId,
        realmNames: group.names,
        itemId,
        samples: [],
      }
      const sample = {
        at,
        currentLow: current.minBuyout || 0,
        marketValue: tsm?.marketValue || 0,
        tsmMinBuyout: tsm?.minBuyout || 0,
        quantity: current.totalQuantity || 0,
      }
      const existingIndex = series.samples.findIndex(
        (value) => String(value.at || "").slice(0, 13) === hourKey
      )
      if (existingIndex >= 0) series.samples[existingIndex] = sample
      else series.samples.push(sample)
      const oldest = now.getTime() - 366 * 24 * 60 * 60 * 1000
      series.samples = compactSamples(
        series.samples.filter(
          (value) => new Date(value.at).getTime() >= oldest
        ),
        now.getTime()
      )
      history.series[key] = series
      recorded += 1
    }
  }
  history.updatedAt = at
  writeJson(historyPath, history)
  metricState.regions[region] = { sourceSignature, updatedAt: at }
  writeJson(statePath, metricState)
  return { tracked: tracked.length, recorded, updatedAt: at }
}

function weekdaySalesForItem(saleHistory, region, itemId) {
  const totals = Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    name: [
      "Sunday",
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
    ][weekday],
    likelySold: 0,
    quantity: 0,
  }))
  for (const [realmKey, realm] of Object.entries(saleHistory?.realms || {})) {
    if (!realmKey.startsWith(`${region}:`)) continue
    for (const [date, daily] of Object.entries(realm.daily || {})) {
      const stats = daily?.items?.[String(itemId)]
      if (!stats) continue
      const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
      totals[weekday].likelySold += Number(stats.likelySold || 0)
      totals[weekday].quantity += Number(stats.likelySoldQuantity || 0)
    }
  }
  return totals
    .filter((row) => row.likelySold > 0 || row.quantity > 0)
    .sort(
      (left, right) =>
        right.quantity - left.quantity || right.likelySold - left.likelySold
    )
    .slice(0, 3)
}

function getItemDashboard({ dataDir, staticDir, region, itemId }) {
  const history = readJson(metricHistoryPath(dataDir), { series: {} })
  const saleHistory = readJson(path.join(dataDir, "realm-sale-history.json"), {
    realms: {},
  })
  const itemNames = readJson(path.join(staticDir, "item_names.json"), {})
  const metadata = catalogItem(
    loadItemCatalog(dataDir, staticDir),
    itemId,
    itemNames[String(itemId)] || `Item ${itemId}`
  )
  const series = Object.values(history.series || {}).filter(
    (entry) =>
      entry.region === region && Number(entry.itemId) === Number(itemId)
  )
  const allSamples = series
    .flatMap((entry) => entry.samples || [])
    .sort((left, right) => String(left.at).localeCompare(String(right.at)))
  const nowMs = Date.now()
  return {
    itemId: Number(itemId),
    itemName: metadata.name || itemNames[String(itemId)] || `Item ${itemId}`,
    className: metadata.className,
    subclassName: metadata.subclassName,
    windows: METRIC_WINDOWS.map(([, days]) =>
      summarizeSamples(allSamples, nowMs, days)
    ),
    realms: series.map((entry) => ({
      connectedRealmId: entry.connectedRealmId,
      realmNames: entry.realmNames,
      windows: METRIC_WINDOWS.map(([, days]) =>
        summarizeSamples(entry.samples || [], nowMs, days)
      ),
    })),
    topWeekdays: weekdaySalesForItem(saleHistory, region, itemId),
    firstSampleAt: allSamples[0]?.at || "",
    lastSampleAt: allSamples.length ? allSamples[allSamples.length - 1].at : "",
  }
}

function getSalesInsights({ dataDir, staticDir, region }) {
  const history = readJson(path.join(dataDir, "realm-sale-history.json"), {
    realms: {},
  })
  const catalog = loadItemCatalog(dataDir, staticDir)
  const rows = []
  for (const [key, realm] of Object.entries(history.realms || {})) {
    if (!key.startsWith(`${region}:`)) continue
    const byType = new Map()
    for (const [itemId, stats] of Object.entries(realm.items || {})) {
      const metadata = catalogItem(catalog, itemId)
      const typeName = metadata.className || "Unknown"
      const current = byType.get(typeName) || {
        typeName,
        likelySold: 0,
        likelyExpired: 0,
        quantity: 0,
        items: 0,
      }
      current.likelySold += Number(stats.likelySold || 0)
      current.likelyExpired += Number(stats.likelyExpired || 0)
      current.quantity += Number(stats.likelySoldQuantity || 0)
      current.items += 1
      byType.set(typeName, current)
    }
    for (const value of byType.values()) {
      const resolved = value.likelySold + value.likelyExpired
      rows.push({
        connectedRealmId: realm.connectedRealmId,
        realmNames: realm.realmNames || [],
        ...value,
        saleRate: resolved ? value.likelySold / resolved : null,
        resolved,
      })
    }
  }
  rows.sort((left, right) => right.quantity - left.quantity)
  return rows
}

module.exports = {
  METRIC_WINDOWS,
  captureMarketMetrics,
  getItemDashboard,
  getSalesInsights,
  summarizeSamples,
  compactSamples,
  parseRealmMarketCsv,
  trackMarketItems,
  weekdaySalesForItem,
}
