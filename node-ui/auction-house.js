/* eslint-env node */

const fs = require("node:fs")
const path = require("node:path")
const {
  catalogFilters,
  catalogItem,
  loadItemCatalog,
} = require("./item-catalog")
const { calculateItemLevel } = require("./item-level-resolver")
const { selectedRuleMatcher } = require("./shopping-lists")
const {
  groupSavedRealms,
  normalizeMarketItem,
  normalizeRegionItem,
  parseCsvItems,
  realmSlug,
} = require("./tsm-market")
const { createVendorPriceService } = require("./vendor-scan")

const preparedAuctionIndexes = new Map()

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function readCsvMap(filePath, normalizer) {
  try {
    return parseCsvItems(fs.readFileSync(filePath, "utf8"), normalizer)
  } catch {
    return new Map()
  }
}

function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

function auctionUnitPrice(auction) {
  const quantity = Math.max(1, Math.trunc(Number(auction?.quantity) || 1))
  return (
    positiveNumber(auction?.unit_price) ||
    (positiveNumber(auction?.buyout)
      ? Math.floor(Number(auction.buyout) / quantity)
      : 0)
  )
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

function marketFiles(dataDir, region, groups) {
  const cacheDir = path.join(dataDir, "tsm-market-cache")
  const slug = region === "NA" ? "us" : "eu"
  const regionItems = readCsvMap(
    path.join(
      cacheDir,
      `public-data-tradeskillmaster-com-retail-${slug}-region-items-csv.csv`
    ),
    normalizeRegionItem
  )
  const commodities = readCsvMap(
    path.join(
      cacheDir,
      `public-data-tradeskillmaster-com-retail-${slug}-commodities-csv.csv`
    ),
    normalizeMarketItem
  )
  const bestRealm = new Map()
  for (const group of groups) {
    let items = new Map()
    for (const realmName of group.names) {
      items = readCsvMap(
        path.join(
          cacheDir,
          `public-data-tradeskillmaster-com-retail-${slug}-realm-${realmSlug(
            realmName
          )}-items-csv.csv`
        ),
        normalizeMarketItem
      )
      if (items.size) break
    }
    for (const item of items.values()) {
      if (!item.marketValue) continue
      const current = bestRealm.get(item.itemId)
      if (!current || item.marketValue > current.marketValue) {
        bestRealm.set(item.itemId, {
          ...item,
          connectedRealmId: group.connectedRealmId,
          realmNames: group.names,
        })
      }
    }
  }
  return { regionItems, commodities, bestRealm }
}

function sourceGroups(region, realms, dataDir) {
  const groups = groupSavedRealms(realms)
  const commodityId = region === "NA" ? -1 : -2
  if (
    fs.existsSync(
      path.join(dataDir, "realm-auctions", `${region}-${commodityId}.json`)
    )
  ) {
    groups.push({
      connectedRealmId: commodityId,
      names: [`${region} Commodities`],
      commodity: true,
    })
  }
  return groups
}

function auctionSourceSignature(region, dataDir, groups) {
  const files = groups.map((group) =>
    path.join(
      dataDir,
      "realm-auctions",
      `${region}-${group.connectedRealmId}.json`
    )
  )
  files.push(path.join(dataDir, "item-catalog.json"))
  const cacheDir = path.join(dataDir, "tsm-market-cache")
  try {
    files.push(
      ...fs
        .readdirSync(cacheDir)
        .filter((name) =>
          name.includes(`retail-${region === "NA" ? "us" : "eu"}-`)
        )
        .map((name) => path.join(cacheDir, name))
    )
  } catch {
    // Missing TSM data is a valid empty source.
  }
  return files
    .map((filePath) => {
      try {
        const stat = fs.statSync(filePath)
        return `${filePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`
      } catch {
        return `${filePath}:missing`
      }
    })
    .join("|")
}

function itemKey(row) {
  return row.petSpeciesId ? `pet:${row.petSpeciesId}` : `item:${row.itemId}`
}

function appendPreparedIndex(index, key, row) {
  if (!index.has(key)) index.set(key, [])
  index.get(key).push(row)
}

function buildPreparedIndexes(rows) {
  const byRealm = new Map()
  const byClass = new Map()
  const bySubclass = new Map()
  const byItem = new Map()
  for (const row of rows) {
    appendPreparedIndex(byRealm, Number(row.connectedRealmId), row)
    appendPreparedIndex(byClass, Number(row.classId), row)
    appendPreparedIndex(
      bySubclass,
      `${Number(row.classId)}:${Number(row.subclassId)}`,
      row
    )
    appendPreparedIndex(byItem, itemKey(row), row)
  }
  return {
    byRealm,
    byClass,
    bySubclass,
    byItem,
    byBuyout: [...rows].sort(
      (left, right) => Number(left.buyout || 0) - Number(right.buyout || 0)
    ),
  }
}

function lowerBuyoutBound(rows, value) {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (Number(rows[middle].buyout || 0) < value) low = middle + 1
    else high = middle
  }
  return low
}

function upperBuyoutBound(rows, value) {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (Number(rows[middle].buyout || 0) <= value) low = middle + 1
    else high = middle
  }
  return low
}

function preparedCandidates(
  prepared,
  values,
  selectedRules = [],
  listsSelected = false
) {
  const candidates = [prepared.rows]
  const indexes = prepared.indexes
  if (!indexes) return prepared.rows
  if (values.connectedRealmId != null) {
    candidates.push(indexes.byRealm.get(values.connectedRealmId) || [])
  }
  if (values.classId != null) {
    candidates.push(indexes.byClass.get(values.classId) || [])
  }
  if (values.classId != null && values.subclassId != null) {
    candidates.push(
      indexes.bySubclass.get(`${values.classId}:${values.subclassId}`) || []
    )
  }
  if (listsSelected) {
    const listKeys = new Set(
      selectedRules.map((rule) =>
        rule.kind === "pet"
          ? `pet:${Number(rule.petSpeciesId)}`
          : `item:${Number(rule.itemId)}`
      )
    )
    const listRows = []
    for (const key of listKeys) {
      listRows.push(...(indexes.byItem.get(key) || []))
    }
    candidates.push(listRows)
  }
  if (values.minBuyoutCopper || values.maxBuyoutCopper) {
    const first = values.minBuyoutCopper
      ? lowerBuyoutBound(indexes.byBuyout, values.minBuyoutCopper)
      : 0
    const last = values.maxBuyoutCopper
      ? upperBuyoutBound(indexes.byBuyout, values.maxBuyoutCopper)
      : indexes.byBuyout.length
    candidates.push(indexes.byBuyout.slice(first, last))
  }
  return candidates.reduce((smallest, rows) =>
    rows.length < smallest.length ? rows : smallest
  )
}

function finalizeRows(rows, sort, limit, itemLevelData, resolveVisibleLevels) {
  const sortKey = String(sort?.key || "buyout")
  const direction = sort?.direction === "desc" ? -1 : 1
  rows.sort((left, right) => {
    const a = left[sortKey]
    const b = right[sortKey]
    if (typeof a === "string" || typeof b === "string") {
      return String(a || "").localeCompare(String(b || "")) * direction
    }
    return (Number(a || 0) - Number(b || 0)) * direction
  })
  const cappedLimit = Math.max(1, Math.min(5000, Number(limit) || 500))
  const visibleRows = rows.slice(0, cappedLimit).map((row) => ({ ...row }))
  const visibleItemKeys = new Set(visibleRows.map(itemKey))
  const pricesByItemRealm = new Map()
  for (const row of rows) {
    const key = itemKey(row)
    if (!visibleItemKeys.has(key)) continue
    if (!pricesByItemRealm.has(key)) pricesByItemRealm.set(key, new Map())
    const realmPrices = pricesByItemRealm.get(key)
    const current = realmPrices.get(row.connectedRealmId)
    if (!current || row.buyout < current) {
      realmPrices.set(row.connectedRealmId, row.buyout)
    }
  }
  for (const row of visibleRows) {
    const prices = Array.from(
      pricesByItemRealm.get(itemKey(row))?.values() || []
    )
    row.currentLow = prices.length ? Math.min(...prices) : row.buyout
    row.currentMean = mean(prices)
    row.currentMedian = median(prices)
    row.currentHigh = prices.length ? Math.max(...prices) : row.buyout
    if (resolveVisibleLevels && !row.itemLevel) {
      row.itemLevel =
        Number(calculateItemLevel(itemLevelData, row.sourceAuction)) || 0
    }
    delete row.sourceAuction
  }
  return visibleRows
}

function queryPreparedIndex({
  prepared,
  values,
  shoppingLists,
  selectedListIds,
  logic,
  sort,
  limit,
  dataDir,
  staticDir,
}) {
  const itemLevelData = readJson(
    path.join(staticDir, "vendor_item_level_data.json"),
    null
  )
  const selectedLists = new Set((selectedListIds || []).map(String))
  const selectedRules = (shoppingLists?.lists || [])
    .filter((list) => selectedLists.has(String(list?.id)))
    .flatMap((list) => (Array.isArray(list?.rules) ? list.rules : []))
  const needsItemLevel =
    values.minItemLevel > 0 ||
    values.maxItemLevel > 0 ||
    String(sort?.key || "") === "itemLevel" ||
    selectedRules.some(
      (rule) =>
        positiveNumber(rule?.minItemLevel) > 0 ||
        positiveNumber(rule?.maxItemLevel) > 0
    )
  const needsVendor = logic === "vendor" || values.minVendorProfitCopper > 0
  const vendor = needsVendor
    ? createVendorPriceService(dataDir, staticDir).service
    : null
  const matchesList = selectedRuleMatcher(shoppingLists, selectedListIds)
  const rows = []
  for (const base of preparedCandidates(
    prepared,
    values,
    selectedRules,
    selectedLists.size > 0
  )) {
    if (
      values.connectedRealmId != null &&
      Number(base.connectedRealmId) !== values.connectedRealmId
    ) {
      continue
    }
    if (values.minBuyoutCopper && base.buyout < values.minBuyoutCopper) continue
    if (values.maxBuyoutCopper && base.buyout > values.maxBuyoutCopper) continue
    if (values.classId != null && base.classId !== values.classId) continue
    if (values.subclassId != null && base.subclassId !== values.subclassId) {
      continue
    }
    if (
      values.query &&
      !`${base.itemName} ${base.itemId} ${base.petSpeciesId}`
        .toLowerCase()
        .includes(values.query)
    ) {
      continue
    }
    if (
      values.minDiscountPercent &&
      base.discountPercent < values.minDiscountPercent
    ) {
      continue
    }
    if (
      values.minProfitCopper &&
      base.estimatedProfit < values.minProfitCopper
    ) {
      continue
    }
    if (values.minSaleRate && base.saleRate < values.minSaleRate) continue
    if (values.minQuantity && base.quantity < values.minQuantity) continue
    const quote = vendor?.getQuote(base.sourceAuction) || null
    if (needsItemLevel && !base.itemLevelResolved) {
      base.itemLevel =
        Number(calculateItemLevel(itemLevelData, base.sourceAuction)) || 0
      base.itemLevelResolved = true
    }
    const itemLevel = needsItemLevel
      ? base.itemLevel
      : Number(quote?.itemLevel || base.itemLevel || 0)
    if (values.minItemLevel && itemLevel < values.minItemLevel) continue
    if (values.maxItemLevel && itemLevel > values.maxItemLevel) continue
    const quality = Number(quote?.quality ?? base.quality ?? -1)
    if (
      matchesList &&
      !matchesList(base.sourceAuction, base.buyout, itemLevel, quality)
    ) {
      continue
    }
    const vendorValue = Number(quote?.price || 0)
    const vendorProfit = vendorValue ? vendorValue - base.buyout : 0
    if (
      values.minVendorProfitCopper &&
      vendorProfit < values.minVendorProfitCopper
    ) {
      continue
    }
    if (
      logic === "market" &&
      (!base.marketValue || base.estimatedProfit <= 0)
    ) {
      continue
    }
    if (logic === "vendor" && (!vendorValue || vendorProfit <= 0)) continue
    rows.push({ ...base, itemLevel, quality, vendorValue, vendorProfit })
  }
  vendor?.flush()
  return {
    rows: finalizeRows(rows, sort, limit, itemLevelData, !needsItemLevel),
    totalMatches: rows.length,
  }
}

function normalizedFilters(filters = {}) {
  const value = (key) => positiveNumber(filters[key])
  return {
    query: String(filters.query || "")
      .trim()
      .toLowerCase(),
    connectedRealmId:
      filters.connectedRealmId === "" || filters.connectedRealmId == null
        ? null
        : Number(filters.connectedRealmId),
    classId:
      filters.classId === "" || filters.classId == null
        ? null
        : Number(filters.classId),
    subclassId:
      filters.subclassId === "" || filters.subclassId == null
        ? null
        : Number(filters.subclassId),
    minBuyoutCopper: value("minBuyoutCopper"),
    maxBuyoutCopper: value("maxBuyoutCopper"),
    minDiscountPercent: value("minDiscountPercent"),
    minProfitCopper: value("minProfitCopper"),
    minSaleRate: Math.min(1, value("minSaleRate")),
    minVendorProfitCopper: value("minVendorProfitCopper"),
    minItemLevel: value("minItemLevel"),
    maxItemLevel: value("maxItemLevel"),
    minQuantity: value("minQuantity"),
  }
}

function queryAuctionHouse({
  region,
  realms,
  dataDir,
  staticDir,
  shoppingLists,
  selectedListIds = [],
  logic = "all",
  filters = {},
  sort = { key: "buyout", direction: "asc" },
  limit = 500,
}) {
  const normalizedRegion = String(region || "NA").toUpperCase()
  const values = normalizedFilters(filters)
  const groups = sourceGroups(normalizedRegion, realms, dataDir)
  const cacheKey = `${normalizedRegion}:${path.resolve(dataDir)}`
  const signature = auctionSourceSignature(normalizedRegion, dataDir, groups)
  const prepared = preparedAuctionIndexes.get(cacheKey)
  if (prepared?.signature === signature) {
    const queried = queryPreparedIndex({
      prepared,
      values,
      shoppingLists,
      selectedListIds,
      logic,
      sort,
      limit,
      dataDir,
      staticDir,
    })
    return {
      region: normalizedRegion,
      logic,
      ...queried,
      scannedAuctions: prepared.scannedAuctions,
      scannedSources: prepared.scannedSources,
      filters: prepared.filters,
      generatedAt: new Date().toISOString(),
      reusedIndex: true,
    }
  }
  const needsPreparedBase =
    logic !== "all" ||
    (selectedListIds || []).length > 0 ||
    values.query ||
    values.connectedRealmId != null ||
    values.classId != null ||
    values.subclassId != null ||
    Object.entries(values).some(
      ([key, value]) =>
        !["query", "connectedRealmId", "classId", "subclassId"].includes(key) &&
        Number(value) > 0
    )
  if (needsPreparedBase) {
    queryAuctionHouse({
      region: normalizedRegion,
      realms,
      dataDir,
      staticDir,
      shoppingLists,
      selectedListIds: [],
      logic: "all",
      filters: {},
      sort: { key: "buyout", direction: "asc" },
      limit: 1,
    })
    return queryAuctionHouse({
      region: normalizedRegion,
      realms,
      dataDir,
      staticDir,
      shoppingLists,
      selectedListIds,
      logic,
      filters,
      sort,
      limit,
    })
  }
  const markets = marketFiles(
    dataDir,
    normalizedRegion,
    groups.filter((group) => !group.commodity)
  )
  const catalog = loadItemCatalog(dataDir, staticDir)
  const itemNames = readJson(path.join(staticDir, "item_names.json"), {})
  const petNames = readJson(path.join(staticDir, "pet_names.json"), {})
  const itemLevelData = readJson(
    path.join(staticDir, "vendor_item_level_data.json"),
    null
  )
  const selectedLists = new Set((selectedListIds || []).map(String))
  const selectedRules = (shoppingLists?.lists || [])
    .filter((list) => selectedLists.has(String(list?.id)))
    .flatMap((list) => (Array.isArray(list?.rules) ? list.rules : []))
  const needsItemLevelBeforeGrouping =
    values.minItemLevel > 0 ||
    values.maxItemLevel > 0 ||
    String(sort?.key || "") === "itemLevel" ||
    selectedRules.some(
      (rule) =>
        positiveNumber(rule?.minItemLevel) > 0 ||
        positiveNumber(rule?.maxItemLevel) > 0
    )
  const needsVendor = logic === "vendor" || values.minVendorProfitCopper > 0
  const vendor = needsVendor
    ? createVendorPriceService(dataDir, staticDir).service
    : null
  const matchesList = selectedRuleMatcher(shoppingLists, selectedListIds)
  const grouped = new Map()
  const itemContexts = new Map()
  let scannedAuctions = 0
  let scannedSources = 0

  for (const group of groups) {
    if (
      values.connectedRealmId != null &&
      Number(group.connectedRealmId) !== values.connectedRealmId
    ) {
      continue
    }
    const cache = readJson(
      path.join(
        dataDir,
        "realm-auctions",
        `${normalizedRegion}-${group.connectedRealmId}.json`
      ),
      null
    )
    if (!cache) continue
    scannedSources += 1
    for (const auction of Array.isArray(cache.auctions) ? cache.auctions : []) {
      scannedAuctions += 1
      const itemId = Number(auction?.item?.id)
      if (!Number.isSafeInteger(itemId) || itemId <= 0) continue
      const unitPrice = auctionUnitPrice(auction)
      if (!unitPrice) continue
      if (values.minBuyoutCopper && unitPrice < values.minBuyoutCopper) continue
      if (values.maxBuyoutCopper && unitPrice > values.maxBuyoutCopper) continue
      const petSpeciesId = Number(auction?.item?.pet_species_id) || 0
      const contextKey = `${group.connectedRealmId}:${itemId}:${petSpeciesId}`
      let context = itemContexts.get(contextKey)
      if (!context) {
        const fallbackName = petSpeciesId
          ? petNames[String(petSpeciesId)] || `Pet ${petSpeciesId}`
          : itemNames[String(itemId)] || `Item ${itemId}`
        const metadata = catalogItem(catalog, itemId, fallbackName)
        const market = group.commodity
          ? markets.commodities.get(itemId)
          : markets.bestRealm.get(itemId)
        const marketValue = Number(market?.marketValue || 0)
        const regional = markets.regionItems.get(itemId)
        context = {
          fallbackName,
          metadata,
          marketValue,
          sellRealmNames: group.commodity
            ? group.names
            : market?.realmNames || [],
          saleRate: Number(regional?.saleRate || 0),
          soldPerDay: Number(regional?.soldPerDay || 0),
        }
        itemContexts.set(contextKey, context)
      }
      const { fallbackName, metadata, marketValue } = context
      if (values.classId != null && metadata.classId !== values.classId)
        continue
      if (
        values.subclassId != null &&
        metadata.subclassId !== values.subclassId
      ) {
        continue
      }
      if (
        values.query &&
        !`${fallbackName} ${itemId} ${petSpeciesId}`
          .toLowerCase()
          .includes(values.query)
      ) {
        continue
      }
      const bonusKey = (auction?.item?.bonus_lists || []).join(".")
      const modifierKey = (auction?.item?.modifiers || [])
        .map((modifier) => `${modifier?.type}:${modifier?.value}`)
        .join(".")
      const quote = vendor?.getQuote(auction) || null
      const itemLevel = needsItemLevelBeforeGrouping
        ? Number(calculateItemLevel(itemLevelData, auction)) || 0
        : Number(quote?.itemLevel || 0)
      if (values.minItemLevel && itemLevel < values.minItemLevel) continue
      if (values.maxItemLevel && itemLevel > values.maxItemLevel) continue

      const quality = Number(quote?.quality ?? metadata.quality ?? -1)
      if (matchesList && !matchesList(auction, unitPrice, itemLevel, quality)) {
        continue
      }
      const estimatedProfit = marketValue
        ? Math.floor(marketValue * 0.95) - unitPrice
        : 0
      const discountPercent = marketValue
        ? (1 - unitPrice / marketValue) * 100
        : 0
      const saleRate = context.saleRate
      const vendorValue = Number(quote?.price || 0)
      const vendorProfit = vendorValue ? vendorValue - unitPrice : 0

      if (
        values.minDiscountPercent &&
        discountPercent < values.minDiscountPercent
      ) {
        continue
      }
      if (values.minProfitCopper && estimatedProfit < values.minProfitCopper) {
        continue
      }
      if (values.minSaleRate && saleRate < values.minSaleRate) continue
      if (
        values.minVendorProfitCopper &&
        vendorProfit < values.minVendorProfitCopper
      ) {
        continue
      }
      if (logic === "market" && (!marketValue || estimatedProfit <= 0)) continue
      if (logic === "vendor" && (!vendorValue || vendorProfit <= 0)) continue

      const quantity = Math.max(1, Math.trunc(Number(auction.quantity) || 1))
      const variant = [itemId, petSpeciesId, bonusKey, modifierKey].join(":")
      const key = `${group.connectedRealmId}:${variant}:${unitPrice}`
      const current = grouped.get(key) || {
        key,
        itemId,
        petSpeciesId,
        itemName: fallbackName,
        classId: metadata.classId,
        className: metadata.className,
        subclassId: metadata.subclassId,
        subclassName: metadata.subclassName,
        quality,
        itemLevel,
        connectedRealmId: group.connectedRealmId,
        realmNames: group.names,
        buyout: unitPrice,
        quantity: 0,
        lotCount: 0,
        marketValue,
        sellRealmNames: context.sellRealmNames,
        discountPercent,
        estimatedProfit,
        saleRate,
        soldPerDay: context.soldPerDay,
        vendorValue,
        vendorProfit,
        firstSeenAt: String(auction.aaa_first_seen_at || ""),
        pulledAt: String(cache.pulledAt || ""),
        sourceAuction: auction,
      }
      current.quantity += quantity
      current.lotCount += 1
      const seen = String(auction.aaa_first_seen_at || "")
      if (
        seen &&
        (!current.firstSeenAt ||
          new Date(seen).getTime() < new Date(current.firstSeenAt).getTime())
      ) {
        current.firstSeenAt = seen
      }
      grouped.set(key, current)
    }
  }
  vendor?.flush()

  const rows = Array.from(grouped.values()).filter(
    (row) => !values.minQuantity || row.quantity >= values.minQuantity
  )
  const noActiveFilters =
    logic === "all" &&
    !(selectedListIds || []).length &&
    !values.query &&
    values.connectedRealmId == null &&
    values.classId == null &&
    values.subclassId == null &&
    !values.minBuyoutCopper &&
    !values.maxBuyoutCopper &&
    !values.minDiscountPercent &&
    !values.minProfitCopper &&
    !values.minSaleRate &&
    !values.minVendorProfitCopper &&
    !values.minItemLevel &&
    !values.maxItemLevel &&
    !values.minQuantity
  const catalogFilterValues = catalogFilters(catalog)
  if (noActiveFilters) {
    preparedAuctionIndexes.set(cacheKey, {
      signature,
      rows,
      indexes: buildPreparedIndexes(rows),
      filters: catalogFilterValues,
      scannedAuctions,
      scannedSources,
    })
  }
  const visibleRows = finalizeRows(
    rows,
    sort,
    limit,
    itemLevelData,
    !needsItemLevelBeforeGrouping
  )
  return {
    region: normalizedRegion,
    logic,
    rows: visibleRows,
    totalMatches: rows.length,
    scannedAuctions,
    scannedSources,
    filters: catalogFilterValues,
    generatedAt: new Date().toISOString(),
  }
}

module.exports = { auctionUnitPrice, normalizedFilters, queryAuctionHouse }
