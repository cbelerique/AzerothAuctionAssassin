/* eslint-env node, es6 */

const fs = require("fs")
const path = require("path")

const HISTORY_SCHEMA = 2
const MAX_RELIABLE_INTERVAL_MS = 90 * 60 * 1000
const MIN_RATE_SAMPLE = 5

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

function positiveInteger(value, fallback = 0) {
  const number = Math.trunc(Number(value))
  return Number.isFinite(number) && number > 0 ? number : fallback
}

function auctionUnitPrice(auction) {
  const quantity = positiveInteger(auction?.quantity, 1)
  const unitPrice = positiveInteger(auction?.unit_price)
  const buyout = positiveInteger(auction?.buyout)
  return unitPrice || (buyout ? Math.floor(buyout / quantity) : 0)
}

function normalizedList(value) {
  return (Array.isArray(value) ? value : [])
    .map((entry) =>
      entry && typeof entry === "object"
        ? Object.keys(entry)
            .sort()
            .map((key) => `${key}:${entry[key]}`)
            .join("=")
        : String(entry)
    )
    .sort()
    .join(";")
}

function auctionFingerprint(auction) {
  const item = auction?.item || {}
  return [
    positiveInteger(item.id),
    auctionUnitPrice(auction),
    positiveInteger(auction?.quantity, 1),
    normalizedList(item.bonus_lists),
    normalizedList(item.modifiers),
    item.context ?? "",
    item.pet_breed_id ?? "",
    item.pet_level ?? "",
    item.pet_quality_id ?? "",
    item.pet_species_id ?? "",
  ].join("|")
}

function auctionId(auction) {
  const id = Number(auction?.id)
  return Number.isSafeInteger(id) && id > 0 ? String(id) : ""
}

function indexAuctions(auctions) {
  const byId = new Map()
  for (const auction of Array.isArray(auctions) ? auctions : []) {
    const id = auctionId(auction)
    if (id) byId.set(id, auction)
  }
  return byId
}

function annotateAuctionFirstSeen(previousCache, currentCache) {
  const previous = indexAuctions(previousCache?.auctions)
  const previousPulledAt = String(previousCache?.pulledAt || "")
  const currentPulledAt = String(currentCache?.pulledAt || "")
  for (const auction of Array.isArray(currentCache?.auctions)
    ? currentCache.auctions
    : []) {
    const prior = previous.get(auctionId(auction))
    const inherited = String(prior?.aaa_first_seen_at || "")
    auction.aaa_first_seen_at =
      inherited || (prior ? previousPulledAt : currentPulledAt)
  }
  return currentCache
}

function pushFingerprint(map, auction) {
  const fingerprint = auctionFingerprint(auction)
  if (!map.has(fingerprint)) map.set(fingerprint, [])
  map.get(fingerprint).push(auction)
}

function classifySnapshotTransition(previousCache, currentCache) {
  const previous = indexAuctions(previousCache?.auctions)
  const current = indexAuctions(currentCache?.auctions)
  const newlyAppeared = new Map()
  for (const [id, auction] of current) {
    if (!previous.has(id)) pushFingerprint(newlyAppeared, auction)
  }

  const previousTime = new Date(previousCache?.pulledAt).getTime()
  const currentTime = new Date(currentCache?.pulledAt).getTime()
  const elapsedMs = currentTime - previousTime
  const reliableInterval =
    Number.isFinite(elapsedMs) &&
    elapsedMs > 0 &&
    elapsedMs <= MAX_RELIABLE_INTERVAL_MS
  const events = []

  for (const [id, auction] of previous) {
    if (current.has(id)) continue
    const itemId = positiveInteger(auction?.item?.id)
    if (!itemId) continue
    const fingerprint = auctionFingerprint(auction)
    const replacements = newlyAppeared.get(fingerprint) || []
    let classification = "ambiguous"
    if (replacements.length) {
      replacements.pop()
      classification = "relisted"
    } else if (reliableInterval) {
      const timeLeft = String(auction?.time_left || "").toUpperCase()
      if (timeLeft === "VERY_LONG" || timeLeft === "LONG") {
        classification = "likelySold"
      } else if (timeLeft === "SHORT") {
        classification = "likelyExpired"
      }
    }
    events.push({
      auctionId: id,
      itemId,
      quantity: positiveInteger(auction?.quantity, 1),
      classification,
    })
  }

  return { elapsedMs, reliableInterval, events }
}

function emptyItemStats(itemId) {
  return {
    itemId: Number(itemId),
    likelySold: 0,
    likelySoldQuantity: 0,
    likelyExpired: 0,
    relisted: 0,
    ambiguous: 0,
    firstObservedAt: "",
    lastObservedAt: "",
  }
}

function getRateDetails(stats) {
  const likelySold = positiveInteger(stats?.likelySold)
  const likelyExpired = positiveInteger(stats?.likelyExpired)
  const sampleSize = likelySold + likelyExpired
  const observedRate = sampleSize ? likelySold / sampleSize : null
  const confidence =
    sampleSize < MIN_RATE_SAMPLE
      ? "insufficient"
      : sampleSize < 20
      ? "low"
      : sampleSize < 50
      ? "medium"
      : "high"
  return {
    likelySold,
    likelyExpired,
    relisted: positiveInteger(stats?.relisted),
    ambiguous: positiveInteger(stats?.ambiguous),
    likelySoldQuantity: positiveInteger(stats?.likelySoldQuantity),
    sampleSize,
    observedRate,
    usable: sampleSize >= MIN_RATE_SAMPLE,
    confidence,
    firstObservedAt: String(stats?.firstObservedAt || ""),
    lastObservedAt: String(stats?.lastObservedAt || ""),
  }
}

function updateRealmSaleHistory({
  historyPath,
  region,
  connectedRealmId,
  realmNames = [],
  previousCache,
  currentCache,
}) {
  if (!previousCache?.pulledAt || !currentCache?.pulledAt) return null
  const transition = classifySnapshotTransition(previousCache, currentCache)
  const history = readJson(historyPath, { schema: HISTORY_SCHEMA, realms: {} })
  if (!history.realms || typeof history.realms !== "object") history.realms = {}
  history.schema = HISTORY_SCHEMA
  const realmKey = `${region}:${connectedRealmId}`
  const realmStats = history.realms[realmKey] || {
    region,
    connectedRealmId: Number(connectedRealmId),
    realmNames: Array.isArray(realmNames) ? realmNames : [],
    transitions: 0,
    items: {},
    daily: {},
  }
  if (Array.isArray(realmNames) && realmNames.length) {
    realmStats.realmNames = realmNames
  }
  const transitionKey = `${previousCache.pulledAt}->${currentCache.pulledAt}`
  if (realmStats.lastTransitionKey === transitionKey) return transition

  realmStats.transitions = positiveInteger(realmStats.transitions) + 1
  realmStats.lastTransitionKey = transitionKey
  realmStats.lastObservedAt = String(currentCache.pulledAt)
  realmStats.items ||= {}
  realmStats.daily ||= {}
  const dateKey = String(currentCache.pulledAt || "").slice(0, 10)
  const daily = realmStats.daily[dateKey] || { items: {} }
  daily.items ||= {}
  for (const event of transition.events) {
    const key = String(event.itemId)
    const stats = realmStats.items[key] || emptyItemStats(event.itemId)
    stats[event.classification] =
      positiveInteger(stats[event.classification]) + 1
    if (event.classification === "likelySold") {
      stats.likelySoldQuantity =
        positiveInteger(stats.likelySoldQuantity) + event.quantity
    }
    if (!stats.firstObservedAt) stats.firstObservedAt = previousCache.pulledAt
    stats.lastObservedAt = currentCache.pulledAt
    realmStats.items[key] = stats
    if (["likelySold", "likelyExpired"].includes(event.classification)) {
      const dailyStats = daily.items[key] || {
        likelySold: 0,
        likelySoldQuantity: 0,
        likelyExpired: 0,
      }
      dailyStats[event.classification] =
        positiveInteger(dailyStats[event.classification]) + 1
      if (event.classification === "likelySold") {
        dailyStats.likelySoldQuantity =
          positiveInteger(dailyStats.likelySoldQuantity) + event.quantity
      }
      daily.items[key] = dailyStats
    }
  }
  if (dateKey) realmStats.daily[dateKey] = daily
  history.realms[realmKey] = realmStats
  writeJson(historyPath, history)
  return transition
}

function loadRealmItemSaleStats(historyPath, region, connectedRealmId, itemId) {
  const history = loadRealmSaleHistory(historyPath)
  return getRealmItemSaleStats(history, region, connectedRealmId, itemId)
}

function loadRealmSaleHistory(historyPath) {
  return readJson(historyPath, { realms: {} })
}

function getRealmItemSaleStats(history, region, connectedRealmId, itemId) {
  const stats =
    history?.realms?.[`${region}:${connectedRealmId}`]?.items?.[String(itemId)]
  return getRateDetails(stats)
}

module.exports = {
  MIN_RATE_SAMPLE,
  annotateAuctionFirstSeen,
  auctionFingerprint,
  auctionUnitPrice,
  classifySnapshotTransition,
  getRateDetails,
  getRealmItemSaleStats,
  loadRealmItemSaleStats,
  loadRealmSaleHistory,
  updateRealmSaleHistory,
}
