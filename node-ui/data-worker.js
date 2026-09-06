/* eslint-env node */

const { parentPort, workerData } = require("node:worker_threads")
const { browseCurrentMarket } = require("./market-browser")
const { queryAuctionHouse } = require("./auction-house")
const {
  captureMarketMetrics,
  getItemDashboard,
  getSalesInsights,
} = require("./market-metrics")
const { scanVendorOpportunities } = require("./vendor-scan")
const {
  annotateAuctionFirstSeen,
  updateRealmSaleHistory,
} = require("./realm-sale-tracker")
const {
  refreshTsmMarketData,
  scanSavedShoppingList,
  scanTsmDeals,
  scanTsmMarket,
} = require("./tsm-market")

function workerFetch() {
  return globalThis.fetch || require("undici").fetch
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(require("node:fs").readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function writeJson(filePath, data) {
  const fs = require("node:fs")
  const path = require("node:path")
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporaryPath, JSON.stringify(data))
  fs.renameSync(temporaryPath, filePath)
}

function readRealmCacheMetadata(payload) {
  const metadata = readJson(`${payload.cachePath}.meta.json`, null)
  if (metadata) return metadata
  const cache = readJson(payload.cachePath, null)
  return cache
    ? {
        pulledAt: String(cache.pulledAt || ""),
        lastModified: String(cache.lastModified || ""),
      }
    : null
}

function finalizeRealmAuctions(payload) {
  const previousCache = readJson(payload.cachePath, null)
  const auctions = []
  for (const archivePath of payload.archivePaths || []) {
    const source = readJson(archivePath, {})
    for (const auction of Array.isArray(source.auctions)
      ? source.auctions
      : []) {
      auctions.push(auction)
    }
  }
  const currentCache = {
    region: payload.region,
    connectedRealmId: payload.connectedRealmId,
    pulledAt: payload.retrievedAt,
    lastModified: payload.lastModified || payload.retrievedAt,
    auctions,
  }
  annotateAuctionFirstSeen(previousCache, currentCache)
  updateRealmSaleHistory({
    historyPath: payload.historyPath,
    region: payload.region,
    connectedRealmId: payload.connectedRealmId,
    realmNames: payload.realmNames,
    previousCache,
    currentCache,
  })
  writeJson(payload.cachePath, currentCache)
  writeJson(`${payload.cachePath}.meta.json`, {
    pulledAt: currentCache.pulledAt,
    lastModified: currentCache.lastModified,
    auctionCount: auctions.length,
  })
  return { auctionCount: auctions.length }
}

async function runTask(task, payload) {
  switch (task) {
    case "query-auction-house":
      return queryAuctionHouse(payload)
    case "browse-current-market":
      return browseCurrentMarket(payload)
    case "capture-market-metrics":
      return captureMarketMetrics(payload)
    case "get-market-dashboard":
      return getItemDashboard(payload)
    case "get-market-sales-insights":
      return getSalesInsights(payload)
    case "scan-vendor-cache":
      return scanVendorOpportunities(payload)
    case "scan-market-shopping-list":
      return scanSavedShoppingList(payload)
    case "scan-tsm-deals":
      return scanTsmDeals({ ...payload, fetchImpl: workerFetch() })
    case "scan-tsm-market":
      return scanTsmMarket({ ...payload, fetchImpl: workerFetch() })
    case "refresh-tsm-market-data":
      return refreshTsmMarketData({ ...payload, fetchImpl: workerFetch() })
    case "read-realm-cache-metadata":
      return readRealmCacheMetadata(payload)
    case "finalize-realm-auctions":
      return finalizeRealmAuctions(payload)
    default:
      throw new Error(`Unknown background data task: ${task}`)
  }
}

function postTaskResult(task, payload, requestId = null) {
  runTask(task, payload)
    .then((result) => {
      parentPort.postMessage({ type: "result", result, requestId })
      if (!workerData?.session) parentPort.close()
    })
    .catch((error) => {
      parentPort.postMessage({
        type: "error",
        error: error?.message || String(error),
        stack: error?.stack || "",
        requestId,
      })
      if (!workerData?.session) parentPort.close()
    })
}

if (workerData?.session) {
  parentPort.on("message", (message) => {
    postTaskResult(message.task, message.payload, message.requestId)
  })
} else {
  postTaskResult(workerData.task, workerData.payload)
}
