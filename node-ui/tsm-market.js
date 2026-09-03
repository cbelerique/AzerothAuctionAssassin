/* eslint-env node, es6 */

const fs = require("fs")
const path = require("path")
const { archiveSource } = require("./source-archive")
const {
  getRealmItemSaleStats,
  loadRealmItemSaleStats,
  loadRealmSaleHistory,
} = require("./realm-sale-tracker")

const TSM_PUBLIC_DATA_BASE = "https://public-data.tradeskillmaster.com"
const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000

function realmSlug(value) {
  return String(value || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
}

function parseCsvLine(line) {
  const values = []
  let value = ""
  let quoted = false

  for (let index = 0; index < String(line || "").length; index += 1) {
    const character = line[index]
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (character === "," && !quoted) {
      values.push(value)
      value = ""
    } else {
      value += character
    }
  }
  values.push(value.replace(/\r$/, ""))
  return values
}

function findCsvItem(csvText, itemId) {
  const wanted = String(Number(itemId))
  if (!wanted || wanted === "NaN") return null
  const lines = String(csvText || "").split("\n")
  if (lines.length < 2) return null
  const headers = parseCsvLine(lines[0])
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line || !line.startsWith(`${wanted},`)) continue
    const values = parseCsvLine(line)
    const row = {}
    headers.forEach((header, column) => {
      row[header] = values[column] ?? ""
    })
    return row
  }
  return null
}

function parseCsvItems(csvText, normalizer) {
  const lines = String(csvText || "").split("\n")
  const items = new Map()
  if (lines.length < 2) return items
  const headers = parseCsvLine(lines[0])
  for (let index = 1; index < lines.length; index += 1) {
    if (!lines[index]?.trim()) continue
    const values = parseCsvLine(lines[index])
    const raw = {}
    headers.forEach((header, column) => {
      raw[header] = values[column] ?? ""
    })
    const item = normalizer(raw)
    if (Number.isSafeInteger(item?.itemId) && item.itemId > 0) {
      items.set(item.itemId, item)
    }
  }
  return items
}

function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

function normalizeRegionItem(row) {
  if (!row) return null
  return {
    itemId: Number(row.itemId),
    name: String(row.name || ""),
    marketValue: positiveNumber(row.marketValue),
    historical: positiveNumber(row.historical),
    avgSalePrice: positiveNumber(row.avgSalePrice),
    saleRate: Math.min(1, Math.max(0, Number(row.saleRate) || 0)),
    soldPerDay: Math.max(0, Number(row.soldPerDay) || 0),
    updatedAt: String(row.updatedAt || ""),
  }
}

function normalizeMarketItem(row) {
  if (!row) return null
  return {
    itemId: Number(row.itemId),
    name: String(row.name || ""),
    marketValue: positiveNumber(row.marketValue),
    minBuyout: positiveNumber(row.minBuyout),
    recent: positiveNumber(row.recent),
    historical: positiveNumber(row.historical),
    updatedAt: String(row.updatedAt || ""),
  }
}

function localAuctionStats(cache, itemId) {
  const wanted = Number(itemId)
  let minBuyout = 0
  let quantityAtMin = 0
  let totalQuantity = 0

  for (const auction of Array.isArray(cache?.auctions) ? cache.auctions : []) {
    if (Number(auction?.item?.id) !== wanted) continue
    const quantity = Math.max(1, Math.trunc(Number(auction.quantity) || 1))
    const unitPrice = positiveNumber(auction.unit_price)
    const totalBuyout = positiveNumber(auction.buyout)
    const price =
      unitPrice || (totalBuyout ? Math.floor(totalBuyout / quantity) : 0)
    if (!price) continue
    totalQuantity += quantity
    if (!minBuyout || price < minBuyout) {
      minBuyout = price
      quantityAtMin = quantity
    } else if (price === minBuyout) {
      quantityAtMin += quantity
    }
  }

  return {
    minBuyout,
    quantityAtMin,
    totalQuantity,
    pulledAt: String(cache?.pulledAt || ""),
  }
}

function localAuctionMinimums(cache) {
  const items = new Map()
  for (const auction of Array.isArray(cache?.auctions) ? cache.auctions : []) {
    const itemId = Number(auction?.item?.id)
    if (!Number.isSafeInteger(itemId) || itemId <= 0) continue
    const quantity = Math.max(1, Math.trunc(Number(auction.quantity) || 1))
    const unitPrice = positiveNumber(auction.unit_price)
    const totalBuyout = positiveNumber(auction.buyout)
    const price =
      unitPrice || (totalBuyout ? Math.floor(totalBuyout / quantity) : 0)
    if (!price) continue
    const current = items.get(itemId) || {
      itemId,
      minBuyout: 0,
      quantityAtMin: 0,
      totalQuantity: 0,
      firstSeenAt: "",
    }
    current.totalQuantity += quantity
    if (!current.minBuyout || price < current.minBuyout) {
      current.minBuyout = price
      current.quantityAtMin = quantity
      current.firstSeenAt = String(auction.aaa_first_seen_at || "")
    } else if (price === current.minBuyout) {
      current.quantityAtMin += quantity
      const seen = String(auction.aaa_first_seen_at || "")
      if (
        seen &&
        (!current.firstSeenAt ||
          new Date(seen).getTime() < new Date(current.firstSeenAt).getTime())
      ) {
        current.firstSeenAt = seen
      }
    }
    items.set(itemId, current)
  }
  return items
}

function auctionUnitPrice(auction) {
  const quantity = Math.max(1, Math.trunc(Number(auction?.quantity) || 1))
  const unitPrice = positiveNumber(auction?.unit_price)
  const totalBuyout = positiveNumber(auction?.buyout)
  return {
    quantity,
    price: unitPrice || (totalBuyout ? Math.floor(totalBuyout / quantity) : 0),
  }
}

function updateShoppingListMinimum(results, key, candidate) {
  const current = results.get(key) || {
    ...candidate,
    buyout: 0,
    quantityAtMin: 0,
    totalQuantity: 0,
    firstSeenAt: "",
  }
  current.totalQuantity += candidate.quantity
  if (!current.buyout || candidate.price < current.buyout) {
    current.buyout = candidate.price
    current.quantityAtMin = candidate.quantity
    current.firstSeenAt = candidate.firstSeenAt
  } else if (candidate.price === current.buyout) {
    current.quantityAtMin += candidate.quantity
    if (
      candidate.firstSeenAt &&
      (!current.firstSeenAt ||
        new Date(candidate.firstSeenAt).getTime() <
          new Date(current.firstSeenAt).getTime())
    ) {
      current.firstSeenAt = candidate.firstSeenAt
    }
  }
  results.set(key, current)
}

function scanSavedShoppingList({
  region,
  realms,
  dataDir,
  desiredItems = {},
  petRules = [],
  mode = "items",
  limit = 1000,
}) {
  const groups = groupSavedRealms(realms)
  if (!groups.length)
    throw new Error(`No saved ${region} realms are available.`)
  if (!["items", "pets"].includes(mode)) {
    throw new Error(`Unknown shopping-list scan mode: ${mode}`)
  }

  const wantedItems = new Map(
    Object.entries(desiredItems || {})
      .map(([itemId, maxGold]) => [Number(itemId), Number(maxGold)])
      .filter(
        ([itemId, maxGold]) =>
          Number.isSafeInteger(itemId) && itemId > 0 && maxGold > 0
      )
  )
  const wantedPets = new Map(
    (Array.isArray(petRules) ? petRules : [])
      .filter((rule) => Number(rule?.petID) > 0 && Number(rule?.price) > 0)
      .map((rule) => [Number(rule.petID), rule])
  )
  if (mode === "items" && !wantedItems.size) {
    throw new Error("The Shopping List is empty.")
  }
  if (mode === "pets" && !wantedPets.size) {
    throw new Error("The Pet shopping list is empty.")
  }

  const matches = new Map()
  let scannedRealms = 0
  for (const group of groups) {
    let cache
    try {
      cache = JSON.parse(
        fs.readFileSync(
          path.join(
            dataDir,
            "realm-auctions",
            `${region}-${group.connectedRealmId}.json`
          ),
          "utf8"
        )
      )
    } catch {
      continue
    }
    scannedRealms += 1
    for (const auction of Array.isArray(cache?.auctions)
      ? cache.auctions
      : []) {
      const { quantity, price } = auctionUnitPrice(auction)
      if (!price) continue
      const firstSeenAt = String(auction?.aaa_first_seen_at || "")

      if (mode === "items") {
        const itemId = Number(auction?.item?.id)
        if (itemId === 82800 || !wantedItems.has(itemId)) continue
        const targetPrice = Math.round(wantedItems.get(itemId) * 10000)
        if (price > targetPrice) continue
        updateShoppingListMinimum(
          matches,
          `${group.connectedRealmId}:${itemId}`,
          {
            mode,
            itemId,
            realmId: group.connectedRealmId,
            realmNames: group.names,
            buyout: 0,
            targetPrice,
            savings: 0,
            discountPercent: 0,
            quantity,
            price,
            firstSeenAt,
            ahPulledAt: String(cache?.pulledAt || ""),
          }
        )
        continue
      }

      if (Number(auction?.item?.id) !== 82800) continue
      const petId = Number(auction?.item?.pet_species_id)
      const rule = wantedPets.get(petId)
      if (!rule) continue
      const level = Number(auction?.item?.pet_level)
      const quality = Number(auction?.item?.pet_quality_id)
      const breed = Number(auction?.item?.pet_breed_id)
      if (!Number.isFinite(level) || level < Number(rule.minLevel || 1))
        continue
      if (quality < Number(rule.minQuality ?? -1)) continue
      if (
        (Array.isArray(rule.excludeBreeds) ? rule.excludeBreeds : []).some(
          (excluded) => Number(excluded) === breed
        )
      ) {
        continue
      }
      const targetPrice = Math.round(Number(rule.price) * 10000)
      if (price > targetPrice) continue
      updateShoppingListMinimum(
        matches,
        `${group.connectedRealmId}:${petId}:${level}:${quality}:${breed}`,
        {
          mode,
          petId,
          realmId: group.connectedRealmId,
          realmNames: group.names,
          level,
          quality,
          breed,
          buyout: 0,
          targetPrice,
          savings: 0,
          discountPercent: 0,
          quantity,
          price,
          firstSeenAt,
          ahPulledAt: String(cache?.pulledAt || ""),
        }
      )
    }
  }

  const results = Array.from(matches.values()).map((row) => ({
    ...row,
    savings: Math.max(0, row.targetPrice - row.buyout),
    discountPercent:
      row.targetPrice > 0 ? (1 - row.buyout / row.targetPrice) * 100 : 0,
  }))
  results.sort(
    (left, right) => right.savings - left.savings || left.buyout - right.buyout
  )
  return {
    region,
    mode,
    scannedRealms,
    listSize: mode === "items" ? wantedItems.size : wantedPets.size,
    totalMatches: results.length,
    results: results.slice(
      0,
      Math.max(1, Math.min(1000, Number(limit) || 200))
    ),
    generatedAt: new Date().toISOString(),
  }
}

function getTsmRegionConfig(region) {
  return {
    NA: { gameType: "retail", regionSlug: "us" },
    EU: { gameType: "retail", regionSlug: "eu" },
  }[String(region || "").toUpperCase()]
}

function cacheFilename(url) {
  return `${url
    .replace(/^https?:\/\//, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")}.csv`
}

async function fetchTextWithTimeout(
  fetchImpl,
  url,
  headers = {},
  timeoutMs = 45000
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers,
    })
    if (response.status === 304) return { notModified: true, response }
    if (!response.ok) {
      const error = new Error(`TSM public data returned ${response.status}`)
      error.status = response.status
      throw error
    }
    return { text: await response.text(), response, notModified: false }
  } finally {
    clearTimeout(timer)
  }
}

async function loadCachedCsv({
  fetchImpl,
  url,
  cacheDir,
  forceRefresh = false,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
}) {
  fs.mkdirSync(cacheDir, { recursive: true })
  const filePath = path.join(cacheDir, cacheFilename(url))
  const metadataPath = `${filePath}.meta.json`
  if (!forceRefresh) {
    try {
      const stat = fs.statSync(filePath)
      if (Date.now() - stat.mtimeMs <= cacheTtlMs) {
        return {
          text: fs.readFileSync(filePath, "utf8"),
          fetchedAt: stat.mtime.toISOString(),
          cached: true,
        }
      }
    } catch {
      // Download below when the cache is absent or unreadable.
    }
  }

  try {
    let metadata = {}
    try {
      metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"))
    } catch {
      // No conditional request metadata is available yet.
    }
    const headers = {}
    if (metadata.etag) headers["If-None-Match"] = metadata.etag
    if (metadata.lastModified) {
      headers["If-Modified-Since"] = metadata.lastModified
    }
    const download = await fetchTextWithTimeout(fetchImpl, url, headers)
    if (download.notModified && fs.existsSync(filePath)) {
      const now = new Date()
      fs.utimesSync(filePath, now, now)
      return {
        text: fs.readFileSync(filePath, "utf8"),
        fetchedAt: now.toISOString(),
        cached: true,
        updated: false,
      }
    }
    const text = download.text
    const responseHeaders = download.response?.headers
    const nextMetadata = {
      etag: responseHeaders?.get?.("etag") || "",
      lastModified: responseHeaders?.get?.("last-modified") || "",
      checkedAt: new Date().toISOString(),
    }
    const archivedFile = archiveSource({
      dataDir: path.dirname(cacheDir),
      category: "tsm-public-data",
      sourceName: cacheFilename(url).replace(/\.csv$/i, ""),
      extension: ".csv",
      content: text,
      retrievedAt: nextMetadata.checkedAt,
      metadata: {
        provider: "TradeSkillMaster public data",
        sourceUrl: url,
        etag: nextMetadata.etag,
        lastModified: nextMetadata.lastModified,
        byteLength: Buffer.byteLength(text, "utf8"),
      },
    })
    fs.writeFileSync(filePath, text, "utf8")
    fs.writeFileSync(
      metadataPath,
      JSON.stringify(nextMetadata, null, 2),
      "utf8"
    )
    return {
      text,
      fetchedAt: nextMetadata.checkedAt,
      cached: false,
      updated: true,
      archivedFile,
    }
  } catch (error) {
    try {
      const stat = fs.statSync(filePath)
      return {
        text: fs.readFileSync(filePath, "utf8"),
        fetchedAt: stat.mtime.toISOString(),
        cached: true,
        stale: true,
        warning: error.message || String(error),
      }
    } catch {
      throw error
    }
  }
}

function groupSavedRealms(realms) {
  const grouped = new Map()
  for (const [name, rawId] of Object.entries(realms || {})) {
    const id = Number(rawId)
    if (!Number.isSafeInteger(id) || id <= 0) continue
    if (!grouped.has(id)) grouped.set(id, [])
    grouped.get(id).push(String(name))
  }
  return Array.from(grouped, ([connectedRealmId, names]) => ({
    connectedRealmId,
    names: names.sort((a, b) => a.localeCompare(b)),
  })).sort((left, right) => left.connectedRealmId - right.connectedRealmId)
}

function tsmUrl(config, pathname) {
  return `${TSM_PUBLIC_DATA_BASE}/${config.gameType}/${config.regionSlug}/${pathname}`
}

async function loadRealmMarketItem({
  fetchImpl,
  config,
  group,
  itemId,
  cacheDir,
  forceRefresh,
}) {
  let lastError = null
  for (const name of group.names) {
    const slug = realmSlug(name)
    if (!slug) continue
    try {
      const source = await loadCachedCsv({
        fetchImpl,
        url: tsmUrl(config, `realm/${slug}/items.csv`),
        cacheDir,
        forceRefresh,
      })
      return {
        item: normalizeMarketItem(findCsvItem(source.text, itemId)),
        source,
        sourceRealm: name,
      }
    } catch (error) {
      lastError = error
    }
  }
  return { item: null, source: null, sourceRealm: "", error: lastError }
}

async function loadRealmMarketSource({
  fetchImpl,
  config,
  group,
  cacheDir,
  forceRefresh,
}) {
  let lastError = null
  for (const name of group.names) {
    const slug = realmSlug(name)
    if (!slug) continue
    try {
      const source = await loadCachedCsv({
        fetchImpl,
        url: tsmUrl(config, `realm/${slug}/items.csv`),
        cacheDir,
        forceRefresh,
      })
      return { source, sourceRealm: name }
    } catch (error) {
      lastError = error
    }
  }
  return { source: null, sourceRealm: "", error: lastError }
}

async function refreshTsmMarketData({
  fetchImpl,
  region,
  realms,
  dataDir,
  forceRefresh = true,
}) {
  const config = getTsmRegionConfig(region)
  if (!config)
    throw new Error("TSM public data supports retail NA and EU here.")
  const cacheDir = path.join(dataDir, "tsm-market-cache")
  const groups = groupSavedRealms(realms)
  const [regionSource, commoditySource, ...realmSources] = await Promise.all([
    loadCachedCsv({
      fetchImpl,
      url: tsmUrl(config, "region/items.csv"),
      cacheDir,
      forceRefresh,
    }),
    loadCachedCsv({
      fetchImpl,
      url: tsmUrl(config, "commodities.csv"),
      cacheDir,
      forceRefresh,
    }),
    ...groups.map((group) =>
      loadRealmMarketSource({
        fetchImpl,
        config,
        group,
        cacheDir,
        forceRefresh,
      })
    ),
  ])
  return {
    region,
    regionSource,
    commoditySource,
    realms: groups.map((group, index) => {
      const result = realmSources[index]
      const firstItem = result.source
        ? parseCsvItems(result.source.text, normalizeMarketItem).values().next()
            .value
        : null
      return {
        ...group,
        sourceRealm: result.sourceRealm,
        fetchedAt: result.source?.fetchedAt || "",
        updatedAt: firstItem?.updatedAt || "",
        cached: Boolean(result.source?.cached),
        stale: Boolean(result.source?.stale),
        error: result.error?.message || "",
      }
    }),
  }
}

async function scanTsmDeals({
  fetchImpl,
  region,
  realms,
  dataDir,
  minDiscountPercent = 20,
  minProfitCopper = 0,
  minSaleRate = 0,
  maxBuyoutCopper = 0,
  includeItemIds = null,
  itemDiscountOverrides = {},
  limit = 200,
}) {
  const config = getTsmRegionConfig(region)
  if (!config)
    throw new Error("Market Scan currently supports retail NA and EU.")
  const groups = groupSavedRealms(realms)
  if (!groups.length)
    throw new Error(`No saved ${region} realms are available.`)
  const cacheDir = path.join(dataDir, "tsm-market-cache")
  const [regionSource, ...realmSources] = await Promise.all([
    loadCachedCsv({
      fetchImpl,
      url: tsmUrl(config, "region/items.csv"),
      cacheDir,
    }),
    ...groups.map((group) =>
      loadRealmMarketSource({
        fetchImpl,
        config,
        group,
        cacheDir,
        forceRefresh: false,
      })
    ),
  ])
  const regionItems = parseCsvItems(regionSource.text, normalizeRegionItem)
  const realmData = groups.map((group, index) => {
    const sourceResult = realmSources[index]
    let auctionCache = null
    try {
      auctionCache = JSON.parse(
        fs.readFileSync(
          path.join(
            dataDir,
            "realm-auctions",
            `${region}-${group.connectedRealmId}.json`
          ),
          "utf8"
        )
      )
    } catch {
      // This realm will simply have no current buy opportunities.
    }
    return {
      group,
      sourceResult,
      marketItems: sourceResult.source
        ? parseCsvItems(sourceResult.source.text, normalizeMarketItem)
        : new Map(),
      auctionCache,
      currentItems: localAuctionMinimums(auctionCache),
    }
  })
  const saleHistoryPath = path.join(dataDir, "realm-sale-history.json")
  const saleHistory = loadRealmSaleHistory(saleHistoryPath)
  const includedItems = Array.isArray(includeItemIds)
    ? new Set(includeItemIds.map(Number).filter((itemId) => itemId > 0))
    : null
  const deals = []
  for (const buyRealm of realmData) {
    for (const current of buyRealm.currentItems.values()) {
      if (includedItems && !includedItems.has(current.itemId)) continue
      if (
        Number(maxBuyoutCopper || 0) > 0 &&
        current.minBuyout > Number(maxBuyoutCopper)
      ) {
        continue
      }
      const regionItem = regionItems.get(current.itemId)
      if (!regionItem || regionItem.saleRate < Number(minSaleRate || 0))
        continue
      let best = null
      for (const sellRealm of realmData) {
        const marketItem = sellRealm.marketItems.get(current.itemId)
        if (!marketItem?.marketValue) continue
        const observed = getRealmItemSaleStats(
          saleHistory,
          region,
          sellRealm.group.connectedRealmId,
          current.itemId
        )
        const rate = observed.usable
          ? observed.observedRate
          : regionItem.saleRate
        const netSale = Math.floor(marketItem.marketValue * 0.95)
        const profit = netSale - current.minBuyout
        const discountPercent =
          marketItem.marketValue > 0
            ? (1 - current.minBuyout / marketItem.marketValue) * 100
            : 0
        const requiredDiscount = Number(
          itemDiscountOverrides?.[String(current.itemId)] ?? minDiscountPercent
        )
        if (
          profit < Number(minProfitCopper || 0) ||
          discountPercent < requiredDiscount
        ) {
          continue
        }
        const score = profit * Math.max(rate, 0.001)
        if (!best || score > best.score) {
          best = {
            sellRealm,
            marketItem,
            observed,
            rate,
            netSale,
            profit,
            discountPercent,
            score,
          }
        }
      }
      if (!best) continue
      deals.push({
        itemId: current.itemId,
        itemName:
          regionItem.name || best.marketItem.name || `Item ${current.itemId}`,
        buyRealmId: buyRealm.group.connectedRealmId,
        buyRealmNames: buyRealm.group.names,
        sellRealmId: best.sellRealm.group.connectedRealmId,
        sellRealmNames: best.sellRealm.group.names,
        currentBuyout: current.minBuyout,
        quantityAtMin: current.quantityAtMin,
        totalQuantity: current.totalQuantity,
        firstSeenAt: current.firstSeenAt,
        ahPulledAt: String(buyRealm.auctionCache?.pulledAt || ""),
        tsmMarket: best.marketItem.marketValue,
        tsmRecent: best.marketItem.recent,
        tsmUpdatedAt: best.marketItem.updatedAt,
        regionalSaleRate: regionItem.saleRate,
        soldPerDay: regionItem.soldPerDay,
        observedSaleRate: best.observed.observedRate,
        observedSample: best.observed.sampleSize,
        rateSource: best.observed.usable ? "aaa-observed" : "tsm-regional",
        rateUsed: best.rate,
        estimatedProfit: best.profit,
        discountPercent: best.discountPercent,
        requiredDiscountPercent: Number(
          itemDiscountOverrides?.[String(current.itemId)] ?? minDiscountPercent
        ),
        score: best.score,
      })
    }
  }
  deals.sort((left, right) => right.score - left.score)
  return {
    region,
    scannedRealms: groups.length,
    deals: deals.slice(0, Math.max(1, Math.min(1000, Number(limit) || 200))),
    totalMatches: deals.length,
    generatedAt: new Date().toISOString(),
    warnings: [
      "TSM market values are base-item aggregates. Verify item level, bonuses, appearance, and exact variant before buying.",
      "Estimated profit subtracts the 5% auction-house cut but not deposits, travel, or transfer costs.",
    ],
  }
}

async function scanTsmMarket({
  fetchImpl,
  region,
  itemId,
  realms,
  dataDir,
  forceRefresh = false,
}) {
  const config = getTsmRegionConfig(region)
  if (!config) {
    throw new Error("TSM Market Scan currently supports retail NA and EU.")
  }
  const normalizedItemId = Number(itemId)
  if (!Number.isSafeInteger(normalizedItemId) || normalizedItemId <= 0) {
    throw new Error("Enter a valid numeric item ID.")
  }

  const cacheDir = path.join(dataDir, "tsm-market-cache")
  const [regionSource, commoditySource] = await Promise.all([
    loadCachedCsv({
      fetchImpl,
      url: tsmUrl(config, "region/items.csv"),
      cacheDir,
      forceRefresh,
    }),
    loadCachedCsv({
      fetchImpl,
      url: tsmUrl(config, "commodities.csv"),
      cacheDir,
      forceRefresh,
    }),
  ])
  const regionItem = normalizeRegionItem(
    findCsvItem(regionSource.text, normalizedItemId)
  )
  const commodityItem = normalizeMarketItem(
    findCsvItem(commoditySource.text, normalizedItemId)
  )
  if (!regionItem && !commodityItem) {
    throw new Error(`TSM public data has no row for item ${normalizedItemId}.`)
  }

  if (commodityItem) {
    return {
      itemId: normalizedItemId,
      itemName: commodityItem.name || regionItem?.name || "",
      region,
      kind: "commodity",
      regionItem,
      rows: [
        {
          connectedRealmId: null,
          realmNames: [`${region} region-wide commodity market`],
          sourceRealm: "",
          realmItem: commodityItem,
          current: {
            minBuyout: commodityItem.minBuyout,
            quantityAtMin: 0,
            totalQuantity: 0,
            pulledAt: commodityItem.updatedAt,
          },
          saleMetric: {
            source: "tsm-regional",
            rate: regionItem?.saleRate || 0,
            observed: null,
          },
          sellScore: Math.round(
            commodityItem.marketValue * (regionItem?.saleRate || 0)
          ),
          sourceFetchedAt: commoditySource.fetchedAt,
          sourceStale: Boolean(commoditySource.stale),
        },
      ],
      warnings: [
        "Commodities use one region-wide auction house, so there is no separate realm to buy from or sell on.",
      ],
    }
  }

  const groups = groupSavedRealms(realms)
  if (!groups.length) {
    throw new Error(`No saved ${region} realms are available to compare.`)
  }
  const realmResults = await Promise.all(
    groups.map((group) =>
      loadRealmMarketItem({
        fetchImpl,
        config,
        group,
        itemId: normalizedItemId,
        cacheDir,
        forceRefresh,
      })
    )
  )

  const saleHistoryPath = path.join(dataDir, "realm-sale-history.json")
  const rows = groups.map((group, index) => {
    const result = realmResults[index]
    const realmItem = result.item
    const auctionCache = (() => {
      try {
        return JSON.parse(
          fs.readFileSync(
            path.join(
              dataDir,
              "realm-auctions",
              `${region}-${group.connectedRealmId}.json`
            ),
            "utf8"
          )
        )
      } catch {
        return null
      }
    })()
    const current = localAuctionStats(auctionCache, normalizedItemId)
    const observed = loadRealmItemSaleStats(
      saleHistoryPath,
      region,
      group.connectedRealmId,
      normalizedItemId
    )
    const saleMetric = {
      source: observed.usable ? "aaa-observed" : "tsm-regional",
      rate: observed.usable ? observed.observedRate : regionItem?.saleRate || 0,
      observed,
    }
    return {
      connectedRealmId: group.connectedRealmId,
      realmNames: group.names,
      sourceRealm: result.sourceRealm,
      realmItem,
      current,
      saleMetric,
      sellScore: realmItem
        ? Math.round(realmItem.marketValue * saleMetric.rate)
        : 0,
      sourceFetchedAt: result.source?.fetchedAt || "",
      sourceStale: Boolean(result.source?.stale),
      error: result.error?.message || "",
    }
  })

  rows.sort((left, right) => right.sellScore - left.sellScore)
  return {
    itemId: normalizedItemId,
    itemName: regionItem?.name || "",
    region,
    kind: "realm-item",
    regionItem,
    rows,
    warnings: [
      "AAA observed sell-through is inferred from hourly auction-ID disappearances. Probable cancel/reposts are excluded, but an unmatched cancellation can still look like a sale.",
      "Until an item has at least 5 resolved realm observations, the sell ranking uses TSM regional sale rate as its fallback.",
    ],
  }
}

module.exports = {
  DEFAULT_CACHE_TTL_MS,
  findCsvItem,
  getTsmRegionConfig,
  groupSavedRealms,
  localAuctionStats,
  localAuctionMinimums,
  normalizeMarketItem,
  normalizeRegionItem,
  parseCsvLine,
  parseCsvItems,
  refreshTsmMarketData,
  realmSlug,
  scanTsmMarket,
  scanTsmDeals,
  scanSavedShoppingList,
}
