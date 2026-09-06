/* eslint-env node, es6 */
/* global require, __dirname, process, console, setTimeout, clearTimeout, setInterval, clearInterval, URL */
const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron")
const path = require("path")
const fs = require("fs")
const https = require("https")
const { Worker } = require("node:worker_threads")
const { fetch } = require("undici")
const { importTsmItems } = require("./tsm-import")
const { parseShoppingListImport } = require("./shopping-list-import")
const { archiveSourceAsync } = require("./source-archive")
const {
  defaultAlertScenarios,
  normalizeAlertScenarios,
} = require("./alert-scenarios")
const { trackMarketItems } = require("./market-metrics")
const {
  migrateLegacyShoppingLists,
  normalizeShoppingLists,
} = require("./shopping-lists")
const {
  loadItemCatalog,
  normalizeCatalogItem,
  saveItemCatalog,
} = require("./item-catalog")
const {
  auctionSourceUrl,
  resolveAuctionSource,
} = require("./blizzard-auction-source")
const {
  isFeedPollingWindow,
  latestBlizzardUpdateTime,
} = require("./feed-monitor")

// Get current app version
const CURRENT_VERSION = require("../package.json").version

// In production (packaged app), __dirname is inside app.asar (read-only)
// In development, __dirname points to the actual node-ui directory
const ROOT = app.isPackaged
  ? path.dirname(app.getPath("exe")) // Executable location
  : path.resolve(__dirname, "..")

// Config file to store custom data directory path (stored in userData so it persists)
const CONFIG_FILE = path.join(app.getPath("userData"), "app-config.json")

function loadConfig() {
  return readJson(CONFIG_FILE, { customDataDir: null })
}

function saveConfig(config) {
  writeJson(CONFIG_FILE, config)
}

// For data directory:
// - Check for custom data directory setting first
// - In development: use project root (same as before)
// - In production: place data next to the app
//   macOS: Next to .app bundle (go up from MacOS to Contents to .app parent)
//   Windows: Next to exe folder (same level as exe)
function getDataDir() {
  // Check for custom data directory setting first
  const config = loadConfig()
  if (config.customDataDir && fs.existsSync(config.customDataDir)) {
    return config.customDataDir
  }

  if (!app.isPackaged) {
    return path.join(ROOT, "AzerothAuctionAssassinData")
  }

  if (process.platform === "darwin") {
    // macOS: exe is at App.app/Contents/MacOS/exe, go up 4 levels to get parent of .app bundle
    // This places data next to the .app bundle, not inside it
    return path.join(
      path.dirname(
        path.dirname(path.dirname(path.dirname(app.getPath("exe"))))
      ),
      "AzerothAuctionAssassinData"
    )
  } else {
    // Windows: Use AppData\Local\AzerothAuctionAssassin\AzerothAuctionAssassinData
    // This provides a persistent location that doesn't change between runs
    const localAppData =
      process.env.LOCALAPPDATA ||
      path.join(app.getPath("home"), "AppData", "Local")
    return path.join(
      localAppData,
      "AzerothAuctionAssassin",
      "AzerothAuctionAssassinData"
    )
  }
}

// For static data directory:
// - In development: use project root
// - In production: use resources folder (where extraResources are placed)
//   macOS: App.app/Contents/Resources/StaticData
//   Windows: resources/StaticData (next to exe)
function getStaticDir() {
  if (!app.isPackaged) {
    return path.join(ROOT, "StaticData")
  }

  // Use process.resourcesPath which Electron provides - works on both platforms
  // This points to the resources directory where extraResources are placed
  // Note: process.resourcesPath is available in Electron packaged apps
  const resourcesPath =
    process.resourcesPath ||
    (process.platform === "darwin"
      ? path.join(path.dirname(path.dirname(app.getPath("exe"))), "Resources")
      : path.join(path.dirname(app.getPath("exe")), "resources"))

  return path.join(resourcesPath, "StaticData")
}

let DATA_DIR = getDataDir()
let STATIC_DIR = getStaticDir()

let BACKUP_DIR = path.join(DATA_DIR, "backup")

// Log paths for debugging - always log in packaged mode to help debug data directory location
console.log("App paths:", {
  isPackaged: app.isPackaged,
  exePath: app.getPath("exe"),
  exeDir: path.dirname(app.getPath("exe")),
  processCwd: process.cwd(),
  processExecPath: process.execPath,
  userData: app.getPath("userData"),
  __dirname: __dirname,
  ROOT: ROOT,
  DATA_DIR: DATA_DIR,
  STATIC_DIR: STATIC_DIR,
})

let FILES = {
  megaData: path.join(DATA_DIR, "mega_data.json"),
  desiredItems: path.join(DATA_DIR, "desired_items.json"),
  ilvlList: path.join(DATA_DIR, "desired_ilvl_list.json"),
  petIlvlList: path.join(DATA_DIR, "desired_pet_ilvl_list.json"),
  realmUpdates: path.join(DATA_DIR, "realm_updates.json"),
  alertScenarios: path.join(DATA_DIR, "alert_scenarios.json"),
  shoppingLists: path.join(DATA_DIR, "shopping-lists.json"),
}

let REALM_FILES = {
  EU: path.join(DATA_DIR, "eu-wow-connected-realm-ids.json"),
  NA: path.join(DATA_DIR, "na-wow-connected-realm-ids.json"),
  EUCLASSIC: path.join(DATA_DIR, "euclassic-wow-connected-realm-ids.json"),
  NACLASSIC: path.join(DATA_DIR, "naclassic-wow-connected-realm-ids.json"),
  NASODCLASSIC: path.join(
    DATA_DIR,
    "nasodclassic-wow-connected-realm-ids.json"
  ),
  EUSODCLASSIC: path.join(
    DATA_DIR,
    "eusodclassic-wow-connected-realm-ids.json"
  ),
}

let alertsProcess = null
let condensedAlertTimer = null
let activeCondensedMonitorId = ""
let mainWindow = null
let logFileStream = null
const activeDataWorkers = new Set()
const dataTaskTails = new Map()
let metricTaskTail = Promise.resolve()
let realmFinalizeTail = Promise.resolve()
let auctionHouseWorker = null
let auctionHouseRequestId = 0
const auctionHouseRequests = new Map()

function runDataWorker(task, payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "data-worker.js"), {
      workerData: { task, payload },
    })
    activeDataWorkers.add(worker)
    let settled = false
    worker.on("message", (message) => {
      if (message?.type === "result") {
        settled = true
        resolve(message.result)
      } else if (message?.type === "error") {
        settled = true
        const error = new Error(message.error || "Background task failed.")
        if (message.stack) error.stack = message.stack
        reject(error)
      }
    })
    worker.on("error", (error) => {
      if (!settled) reject(error)
      settled = true
    })
    worker.on("exit", (code) => {
      activeDataWorkers.delete(worker)
      if (!settled && code !== 0) {
        reject(new Error(`Background task stopped with code ${code}.`))
      } else if (!settled) {
        reject(new Error("Background task ended before returning a result."))
      }
      settled = true
    })
  })
}

function ensureAuctionHouseWorker() {
  if (auctionHouseWorker) return auctionHouseWorker
  const worker = new Worker(path.join(__dirname, "data-worker.js"), {
    workerData: { session: true },
  })
  auctionHouseWorker = worker
  activeDataWorkers.add(worker)
  worker.on("message", (message) => {
    const pending = auctionHouseRequests.get(message?.requestId)
    if (!pending) return
    auctionHouseRequests.delete(message.requestId)
    if (message.type === "result") pending.resolve(message.result)
    else {
      const error = new Error(message.error || "Auction query failed.")
      if (message.stack) error.stack = message.stack
      pending.reject(error)
    }
  })
  const failPending = (error) => {
    activeDataWorkers.delete(worker)
    if (auctionHouseWorker === worker) auctionHouseWorker = null
    for (const pending of auctionHouseRequests.values()) pending.reject(error)
    auctionHouseRequests.clear()
  }
  worker.on("error", failPending)
  worker.on("exit", (code) => {
    if (auctionHouseWorker !== worker) return
    failPending(new Error(`Auction data worker stopped with code ${code}.`))
  })
  return worker
}

function runAuctionHouseWorker(payload) {
  return new Promise((resolve, reject) => {
    const requestId = ++auctionHouseRequestId
    auctionHouseRequests.set(requestId, { resolve, reject })
    ensureAuctionHouseWorker().postMessage({
      requestId,
      task: "query-auction-house",
      payload,
    })
  })
}

function queueDataTask(key, createTask) {
  const previous = dataTaskTails.get(key) || Promise.resolve()
  const task = previous.catch(() => {}).then(createTask)
  const tail = task.catch(() => {})
  dataTaskTails.set(key, tail)
  tail.finally(() => {
    if (dataTaskTails.get(key) === tail) dataTaskTails.delete(key)
  })
  return task
}

function queueMarketMetrics(region, realms, itemIds = []) {
  trackMarketItems(DATA_DIR, itemIds)
  const task = metricTaskTail
    .catch(() => {})
    .then(() =>
      runDataWorker("capture-market-metrics", {
        dataDir: DATA_DIR,
        region,
        realms,
        itemIds: [],
      })
    )
  metricTaskTail = task
  return task
}

function queueRealmFinalize(payload) {
  const task = realmFinalizeTail
    .catch(() => {})
    .then(() => runDataWorker("finalize-realm-auctions", payload))
  realmFinalizeTail = task
  return task
}

function formatLogTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(
    date.getSeconds()
  )}`
}

function timestampLogMessage(message) {
  const timestamp = formatLogTimestamp()
  const lines = String(message ?? "")
    .replace(/\r/g, "")
    .split("\n")
  const formatted = lines
    .filter((line) => line.length > 0)
    .map((line) => `[${timestamp}] ${line}`)
    .join("\n")
  return formatted ? `${formatted}\n` : ""
}

function emitLogMessage(message) {
  const formatted = timestampLogMessage(message)
  if (!formatted) return ""
  BrowserWindow.getAllWindows().forEach((win) =>
    win.webContents.send("mega-log", formatted)
  )
  if (logFileStream) logFileStream.write(formatted)
  return formatted
}

function readJson(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    return JSON.parse(raw)
  } catch (err) {
    return fallback
  }
}

function writeJson(filePath, data) {
  try {
    // Ensure directory exists
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2))
    return { success: true }
  } catch (error) {
    console.error(`Failed to write JSON file: ${filePath}`, error)
    return { success: false, error: error.message }
  }
}

async function refreshBlizzardItemMetadata(region, rawItemIds) {
  const normalizedRegion = String(region || "").toUpperCase()
  const itemIds = Array.from(
    new Set(
      (rawItemIds || [])
        .map(Number)
        .filter((itemId) => Number.isSafeInteger(itemId) && itemId > 0)
    )
  ).slice(0, 100)
  if (!["NA", "EU"].includes(normalizedRegion) || !itemIds.length) {
    throw new Error(
      "A retail region and at least one valid item ID are required."
    )
  }
  const credentials = readJson(FILES.megaData, {})
  const clientId = String(credentials.WOW_CLIENT_ID || "").trim()
  const clientSecret = String(credentials.WOW_CLIENT_SECRET || "").trim()
  if (!clientId || !clientSecret) {
    throw new Error("Blizzard credentials are missing.")
  }
  const tokenResponse = await fetch("https://oauth.battle.net/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(
        `${clientId}:${clientSecret}`
      ).toString("base64")}`,
    },
    body: "grant_type=client_credentials",
  })
  const tokenData = await tokenResponse.json().catch(() => ({}))
  if (!tokenResponse.ok || !tokenData.access_token) {
    throw new Error("Blizzard authentication failed.")
  }
  const host = normalizedRegion === "NA" ? "us" : "eu"
  const locale = normalizedRegion === "NA" ? "en_US" : "en_GB"
  const params = new URLSearchParams({
    namespace: `static-${host}`,
    locale,
  })
  const catalog = loadItemCatalog(DATA_DIR, STATIC_DIR)
  const items = []
  const errors = []
  for (let offset = 0; offset < itemIds.length; offset += 8) {
    const batch = itemIds.slice(offset, offset + 8)
    const responses = await Promise.all(
      batch.map(async (itemId) => {
        const response = await fetch(
          `https://${host}.api.blizzard.com/data/wow/item/${itemId}?${params}`,
          { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
        )
        const raw = await response.json().catch(() => ({}))
        if (!response.ok) {
          return { itemId, error: raw.detail || `HTTP ${response.status}` }
        }
        return { itemId, item: normalizeCatalogItem(raw) }
      })
    )
    for (const result of responses) {
      if (result.item) {
        catalog.items[String(result.itemId)] = result.item
        items.push(result.item)
      } else {
        errors.push({ itemId: result.itemId, error: result.error })
      }
    }
  }
  saveItemCatalog(DATA_DIR, catalog)
  trackMarketItems(
    DATA_DIR,
    items.map((item) => item.itemId)
  )
  return { items, errors }
}

function getTimestampInt() {
  const now = new Date()
  return (
    now.getFullYear() * 1_000_000 +
    (now.getMonth() + 1) * 10_000 +
    now.getDate() * 100 +
    now.getHours()
  )
}

function saveBackup(fileType, data) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
    const timestamp = getTimestampInt()
    const backupFilenames = {
      megaData: `${timestamp}_mega_data.json`,
      desiredItems: `${timestamp}_desired_items.json`,
      ilvlList: `${timestamp}_desired_ilvl_list.json`,
      petIlvlList: `${timestamp}_desired_pet_ilvl_list.json`,
      alertScenarios: `${timestamp}_alert_scenarios.json`,
      shoppingLists: `${timestamp}_shopping_lists.json`,
    }
    const backupFilename = backupFilenames[fileType]
    if (backupFilename) {
      const backupPath = path.join(BACKUP_DIR, backupFilename)
      writeJson(backupPath, data)
    }
  } catch (err) {
    console.error("Failed to create backup:", err)
  }
}

function ensureDataFiles() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.mkdirSync(BACKUP_DIR, { recursive: true })

  // Create logs directory
  const LOGS_DIR = path.join(DATA_DIR, "logs")
  fs.mkdirSync(LOGS_DIR, { recursive: true })

  // Create timestamped log file
  if (!logFileStream) {
    const now = new Date()
    const timestamp =
      now.getFullYear().toString() +
      String(now.getMonth() + 1).padStart(2, "0") +
      String(now.getDate()).padStart(2, "0") +
      "_" +
      String(now.getHours()).padStart(2, "0") +
      String(now.getMinutes()).padStart(2, "0") +
      String(now.getSeconds()).padStart(2, "0")
    const logFilePath = path.join(LOGS_DIR, `aaa_log_${timestamp}.txt`)
    logFileStream = fs.createWriteStream(logFilePath, {
      flags: "a",
      encoding: "utf8",
    })
    const startMessage = `=== Log started at ${now.toISOString()} ===\n`
    logFileStream.write(startMessage)
  }

  const defaults = {
    [FILES.megaData]: {
      MEGA_WEBHOOK_URL: "",
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_CHAT_ID: "",
      WOW_CLIENT_ID: "",
      WOW_CLIENT_SECRET: "",
      WOW_REGION: "EU",
      EXTRA_ALERTS: "[]",
      SHOW_BID_PRICES: false,
      MEGA_THREADS: 10,
      WOWHEAD_LINK: false,
      SCAN_TIME_MIN: -1,
      SCAN_TIME_MAX: 3,
      NO_LINKS: false,
      NO_RUSSIAN_REALMS: false,
      USE_POST_MIDNIGHT_ILVL: true,
      DISCOUNT_PERCENT: 10,
      TOKEN_PRICE: 0,
      REFRESH_ALERTS: false,
      DEBUG: false,
      FACTION: "all",
      DISCORD_ALERTS_ENABLED: false,
      TELEGRAM_ALERTS_ENABLED: true,
      IN_APP_ALERTS_ENABLED: false,
      ALERT_SOUND_ENABLED: false,
      ALERT_SOUND_VOLUME: 70,
      ALERT_SOUND_FILE: "",
      MAX_IN_APP_ALERTS: 120,
      MAX_TELEGRAM_MESSAGES_PER_30_SECONDS: 20,
      VENDOR_SNIPES_ENABLED: false,
      MARKET_SCAN_ALERTS_ENABLED: true,
      MARKET_SCAN_MIN_DISCOUNT_PERCENT: 20,
      MARKET_SCAN_MIN_PROFIT_COPPER: 1000000,
      MARKET_SCAN_MIN_SALE_RATE_PERCENT: 1,
      MARKET_SCAN_MAX_BUYOUT_COPPER: 0,
      MARKET_SCAN_RESULT_LIMIT: 200,
      MIN_VENDOR_PROFIT_COPPER: 0,
      MIN_VENDOR_TOTAL_PROFIT_COPPER: 0,
      RUN_SCAN_ON_OPEN: true,
      AUTO_REFRESH_MARKET_DATA: true,
    },
    [FILES.desiredItems]: {},
    [FILES.ilvlList]: [],
    [FILES.petIlvlList]: [],
    [FILES.realmUpdates]: {},
    [FILES.alertScenarios]: defaultAlertScenarios(readJson(FILES.megaData, {})),
  }

  for (const [filePath, fallback] of Object.entries(defaults)) {
    if (!fs.existsSync(filePath)) {
      writeJson(filePath, fallback)
    }
  }

  if (!fs.existsSync(FILES.shoppingLists)) {
    writeJson(
      FILES.shoppingLists,
      migrateLegacyShoppingLists(
        readJson(FILES.desiredItems, {}),
        readJson(FILES.petIlvlList, [])
      )
    )
  }

  // Initialize realm list files if they don't exist (empty objects)
  // They will be populated by the reset function using hardcoded data
  for (const filePath of Object.values(REALM_FILES)) {
    if (!fs.existsSync(filePath)) {
      writeJson(filePath, {})
    }
  }
}

function normalizeMegaData(input) {
  const boolKeys = new Set([
    "SHOW_BID_PRICES",
    "WOWHEAD_LINK",
    "NO_LINKS",
    "NO_RUSSIAN_REALMS",
    "USE_POST_MIDNIGHT_ILVL",
    "REFRESH_ALERTS",
    "DEBUG",
    "DISCORD_ALERTS_ENABLED",
    "TELEGRAM_ALERTS_ENABLED",
    "IN_APP_ALERTS_ENABLED",
    "ALERT_SOUND_ENABLED",
    "VENDOR_SNIPES_ENABLED",
    "MARKET_SCAN_ALERTS_ENABLED",
    "RUN_SCAN_ON_OPEN",
    "AUTO_REFRESH_MARKET_DATA",
  ])
  const intKeys = new Set([
    "MEGA_THREADS",
    "SCAN_TIME_MIN",
    "SCAN_TIME_MAX",
    "TOKEN_PRICE",
    "MAX_IN_APP_ALERTS",
    "MAX_TELEGRAM_MESSAGES_PER_30_SECONDS",
    "ALERT_SOUND_VOLUME",
    "MIN_VENDOR_PROFIT_COPPER",
    "MIN_VENDOR_TOTAL_PROFIT_COPPER",
    "MARKET_SCAN_MIN_DISCOUNT_PERCENT",
    "MARKET_SCAN_MIN_PROFIT_COPPER",
    "MARKET_SCAN_MIN_SALE_RATE_PERCENT",
    "MARKET_SCAN_MAX_BUYOUT_COPPER",
    "MARKET_SCAN_RESULT_LIMIT",
  ])

  const output = {
    DISCORD_ALERTS_ENABLED: false,
    TELEGRAM_ALERTS_ENABLED: true,
    IN_APP_ALERTS_ENABLED: false,
    ALERT_SOUND_ENABLED: false,
    ALERT_SOUND_VOLUME: 70,
    ALERT_SOUND_FILE: "",
    MAX_IN_APP_ALERTS: 120,
    MAX_TELEGRAM_MESSAGES_PER_30_SECONDS: 20,
    VENDOR_SNIPES_ENABLED: false,
    MARKET_SCAN_ALERTS_ENABLED: true,
    MARKET_SCAN_MIN_DISCOUNT_PERCENT: 20,
    MARKET_SCAN_MIN_PROFIT_COPPER: 1000000,
    MARKET_SCAN_MIN_SALE_RATE_PERCENT: 1,
    MARKET_SCAN_MAX_BUYOUT_COPPER: 0,
    MARKET_SCAN_RESULT_LIMIT: 200,
    MIN_VENDOR_PROFIT_COPPER: 0,
    MIN_VENDOR_TOTAL_PROFIT_COPPER: 0,
    RUN_SCAN_ON_OPEN: true,
    AUTO_REFRESH_MARKET_DATA: true,
    ...(input || {}),
  }
  for (const key of Object.keys(output)) {
    if (boolKeys.has(key)) {
      const v = output[key]
      if (typeof v === "string") {
        output[key] = v.trim().toLowerCase() === "true"
      } else {
        output[key] = Boolean(v)
      }
    } else if (intKeys.has(key)) {
      const num = Number(output[key])
      output[key] = Number.isFinite(num) ? num : 0
    }
  }
  return output
}

function normalizeKV(input) {
  const out = {}
  Object.entries(input || {}).forEach(([k, v]) => {
    const num = Number(v)
    if (!Number.isNaN(num)) {
      out[String(k)] = num
    }
  })
  return out
}

function normalizeIlvlRules(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((rule) => ({
      ilvl: Number(rule.ilvl) || 0,
      max_ilvl: Number(rule.max_ilvl) || Number(rule.ilvl) || 0,
      buyout: Number(rule.buyout) || 0,
      sockets: Boolean(rule.sockets),
      speed: Boolean(rule.speed),
      leech: Boolean(rule.leech),
      avoidance: Boolean(rule.avoidance),
      crit: Boolean(rule.crit),
      haste: Boolean(rule.haste),
      mastery: Boolean(rule.mastery),
      versatility: Boolean(rule.versatility),
      item_ids: Array.isArray(rule.item_ids)
        ? rule.item_ids.map((id) => Number(id)).filter((n) => !Number.isNaN(n))
        : [],
      required_min_lvl: Number(rule.required_min_lvl) || 1,
      required_max_lvl: Number(rule.required_max_lvl) || 1000,
      bonus_lists: Array.isArray(rule.bonus_lists)
        ? rule.bonus_lists
            .map((id) => Number(id))
            .filter((n) => !Number.isNaN(n))
        : [],
      modifier_values: Array.isArray(rule.modifier_values)
        ? rule.modifier_values
            .map((id) => Number(id))
            .filter((n) => !Number.isNaN(n))
        : [],
      modifier_objects: Array.isArray(rule.modifier_objects)
        ? rule.modifier_objects
            .map((m) => ({
              type: Number(m?.type),
              value: Number(m?.value),
            }))
            .filter((m) => Number.isFinite(m.type) && Number.isFinite(m.value))
        : [],
    }))
    .filter((rule) => rule.buyout > 0)
}

function normalizePetIlvlRules(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((rule) => ({
      petID: Number(rule.petID) || 0,
      price: Number(rule.price) || 0,
      minLevel: Number(rule.minLevel) || 1,
      minQuality:
        rule.minQuality === undefined ? -1 : Number(rule.minQuality) || -1,
      excludeBreeds: Array.isArray(rule.excludeBreeds)
        ? rule.excludeBreeds
            .map((id) => Number(id))
            .filter((n) => !Number.isNaN(n))
        : [],
    }))
    .filter((rule) => rule.petID && rule.price > 0)
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 900,
    minWidth: 1000,
    minHeight: 720,
    backgroundColor: "#0c1116",
    show: true, // Show immediately
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  })

  const htmlPath = path.join(__dirname, "index.html")
  console.log("Loading HTML from:", htmlPath)

  mainWindow.loadFile(htmlPath).catch((err) => {
    console.error("Failed to load HTML:", err)
    // Show native error dialog since renderer may not be ready
    dialog.showErrorBox(
      "Failed to Load Application",
      `Failed to load the application window: ${err.message}`
    )
  })

  // Set default zoom to 80%
  mainWindow.webContents.setZoomFactor(0.8)

  // Listen for zoom changes and notify renderer
  mainWindow.webContents.on("zoom-changed", () => {
    const zoomFactor = mainWindow.webContents.getZoomFactor()
    mainWindow.webContents.send("zoom-changed", zoomFactor)
  })

  // Ensure window is visible and focused when ready
  mainWindow.once("ready-to-show", () => {
    console.log("Window ready to show")
    if (!mainWindow.isVisible()) {
      mainWindow.show()
    }
    mainWindow.focus()
    // Send initial zoom level
    const zoomFactor = mainWindow.webContents.getZoomFactor()
    mainWindow.webContents.send("zoom-changed", zoomFactor)
  })

  // Fallback: show window after a short delay if ready-to-show doesn't fire
  setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) {
      console.log("Fallback: showing window")
      mainWindow.show()
      mainWindow.focus()
    }
  }, 1000)

  // Handle page load errors
  mainWindow.webContents.on(
    "did-fail-load",
    (event, errorCode, errorDescription) => {
      console.error("Failed to load page:", errorCode, errorDescription)
    }
  )

  // Open external links in the system's default browser instead of Electron window
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: "deny" }
  })

  // Prevent navigation within the Electron window - open external URLs in system browser
  mainWindow.webContents.on("will-navigate", (event, navigationUrl) => {
    try {
      const parsedUrl = new URL(navigationUrl)
      const currentUrlString = mainWindow.webContents.getURL()

      // If current URL is file://, any http/https URL should open externally
      if (currentUrlString.startsWith("file://")) {
        if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
          event.preventDefault()
          shell.openExternal(navigationUrl)
        }
      } else {
        // If navigating to a different origin, open in system browser
        const currentUrl = new URL(currentUrlString)
        if (parsedUrl.origin !== currentUrl.origin) {
          event.preventDefault()
          shell.openExternal(navigationUrl)
        }
      }
    } catch (err) {
      // If URL parsing fails, allow navigation (fallback)
      console.error("Error parsing URL in will-navigate:", err)
    }
  })

  // Open DevTools in development (uncomment for debugging)
  // mainWindow.webContents.openDevTools();
}

function setupIpc() {
  ipcMain.handle("load-state", () => {
    ensureDataFiles()
    const rawMegaData = readJson(FILES.megaData, {})
    // Normalize mega data to ensure boolean values are properly converted
    const normalizedMegaData = normalizeMegaData(rawMegaData)
    return {
      megaData: normalizedMegaData,
      desiredItems: readJson(FILES.desiredItems, {}),
      ilvlList: readJson(FILES.ilvlList, []),
      petIlvlList: readJson(FILES.petIlvlList, []),
      realmUpdates: readJson(FILES.realmUpdates, {}),
      alertScenarios: readJson(
        FILES.alertScenarios,
        defaultAlertScenarios(normalizedMegaData)
      ),
      shoppingLists: normalizeShoppingLists(
        readJson(FILES.shoppingLists, { lists: [] })
      ),
      processRunning: Boolean(alertsProcess),
    }
  })

  // Helper function to send log messages to renderer
  const sendToLogPanel = (message) => {
    emitLogMessage(message)
  }

  /**
   * Refresh all data paths after config changes
   * Recomputes DATA_DIR, STATIC_DIR, BACKUP_DIR, FILES, and REALM_FILES
   * and ensures data files exist in the new location
   */
  function refreshDataPaths() {
    DATA_DIR = getDataDir()
    STATIC_DIR = getStaticDir()
    BACKUP_DIR = path.join(DATA_DIR, "backup")

    FILES = {
      megaData: path.join(DATA_DIR, "mega_data.json"),
      desiredItems: path.join(DATA_DIR, "desired_items.json"),
      ilvlList: path.join(DATA_DIR, "desired_ilvl_list.json"),
      petIlvlList: path.join(DATA_DIR, "desired_pet_ilvl_list.json"),
      realmUpdates: path.join(DATA_DIR, "realm_updates.json"),
      alertScenarios: path.join(DATA_DIR, "alert_scenarios.json"),
      shoppingLists: path.join(DATA_DIR, "shopping-lists.json"),
    }

    REALM_FILES = {
      EU: path.join(DATA_DIR, "eu-wow-connected-realm-ids.json"),
      NA: path.join(DATA_DIR, "na-wow-connected-realm-ids.json"),
      EUCLASSIC: path.join(DATA_DIR, "euclassic-wow-connected-realm-ids.json"),
      NACLASSIC: path.join(DATA_DIR, "naclassic-wow-connected-realm-ids.json"),
      NASODCLASSIC: path.join(
        DATA_DIR,
        "nasodclassic-wow-connected-realm-ids.json"
      ),
      EUSODCLASSIC: path.join(
        DATA_DIR,
        "eusodclassic-wow-connected-realm-ids.json"
      ),
    }

    // Re-ensure data files exist in new location
    ensureDataFiles()

    // Update megaAlerts paths if available
    const resolvedPath = require.resolve("./mega-alerts.js")
    const megaAlerts = require(resolvedPath)
    if (megaAlerts.setPaths) {
      megaAlerts.setPaths(DATA_DIR, STATIC_DIR)
    }

    const logMsg = `[CONFIG] Data paths refreshed to: ${DATA_DIR}\n`
    console.log(logMsg.trim())
    sendToLogPanel(logMsg)

    // Notify renderer to reload state from the new directory
    BrowserWindow.getAllWindows().forEach((win) =>
      win.webContents.send("reload-state")
    )
  }

  ipcMain.handle("save-mega-data", (_event, payload) => {
    const normalized = normalizeMegaData(payload || {})
    const logMsg = `[SAVE] Saving mega_data.json to: ${FILES.megaData}\n`
    console.log(logMsg.trim())
    sendToLogPanel(logMsg)
    writeJson(FILES.megaData, normalized)
    saveBackup("megaData", normalized)
    const successMsg = `[SAVE] Successfully saved mega_data.json\n`
    console.log(successMsg.trim())
    sendToLogPanel(successMsg)
    return normalized
  })

  ipcMain.handle("save-items", (_event, payload) => {
    const normalized = normalizeKV(payload || {})
    const logMsg = `[SAVE] Saving desired_items.json to: ${FILES.desiredItems}\n`
    console.log(logMsg.trim())
    sendToLogPanel(logMsg)
    writeJson(FILES.desiredItems, normalized)
    saveBackup("desiredItems", normalized)
    const successMsg = `[SAVE] Successfully saved desired_items.json\n`
    console.log(successMsg.trim())
    sendToLogPanel(successMsg)
    return normalized
  })

  ipcMain.handle("save-alert-scenarios", (_event, payload) => {
    const normalized = normalizeAlertScenarios(payload)
    writeJson(FILES.alertScenarios, normalized)
    saveBackup("alertScenarios", normalized)
    return normalized
  })

  ipcMain.handle("save-shopping-lists", (_event, payload) => {
    const normalized = normalizeShoppingLists(payload)
    writeJson(FILES.shoppingLists, normalized)
    saveBackup("shoppingLists", normalized)
    return normalized
  })

  ipcMain.handle("parse-shopping-list-import", (_event, payload = {}) => {
    return parseShoppingListImport(payload.text, payload.source)
  })

  ipcMain.handle("query-auction-house", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      return await queueDataTask(`auction-house:${normalizedRegion}`, () =>
        runAuctionHouseWorker({
          ...payload,
          region: normalizedRegion,
          realms: readJson(realmFile, {}),
          dataDir: DATA_DIR,
          staticDir: STATIC_DIR,
          shoppingLists: normalizeShoppingLists(
            readJson(FILES.shoppingLists, { lists: [] })
          ),
        })
      )
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("import-tsm-items", (_event, exportString) => {
    return importTsmItems(exportString)
  })

  ipcMain.handle("save-ilvl", (_event, payload) => {
    const normalized = normalizeIlvlRules(payload || [])
    const logMsg = `[SAVE] Saving desired_ilvl_list.json to: ${FILES.ilvlList}\n`
    console.log(logMsg.trim())
    sendToLogPanel(logMsg)
    writeJson(FILES.ilvlList, normalized)
    saveBackup("ilvlList", normalized)
    const successMsg = `[SAVE] Successfully saved desired_ilvl_list.json\n`
    console.log(successMsg.trim())
    sendToLogPanel(successMsg)
    return normalized
  })

  ipcMain.handle("save-pet-ilvl", (_event, payload) => {
    const normalized = normalizePetIlvlRules(payload || [])
    const logMsg = `[SAVE] Saving desired_pet_ilvl_list.json to: ${FILES.petIlvlList}\n`
    console.log(logMsg.trim())
    sendToLogPanel(logMsg)
    writeJson(FILES.petIlvlList, normalized)
    saveBackup("petIlvlList", normalized)
    const successMsg = `[SAVE] Successfully saved desired_pet_ilvl_list.json\n`
    console.log(successMsg.trim())
    sendToLogPanel(successMsg)
    return normalized
  })

  // Reset handlers - clear data for each page
  ipcMain.handle("reset-mega-data", () => {
    const defaultData = readJson(
      path.join(DATA_DIR, "example_mega_data.json"),
      {
        MEGA_WEBHOOK_URL: "",
        TELEGRAM_BOT_TOKEN: "",
        TELEGRAM_CHAT_ID: "",
        WOW_CLIENT_ID: "",
        WOW_CLIENT_SECRET: "",
        WOW_REGION: "EU",
        EXTRA_ALERTS: "[]",
        SHOW_BID_PRICES: false,
        MEGA_THREADS: 10,
        WOWHEAD_LINK: false,
        SCAN_TIME_MIN: -1,
        SCAN_TIME_MAX: 3,
        NO_LINKS: false,
        NO_RUSSIAN_REALMS: false,
        USE_POST_MIDNIGHT_ILVL: true,
        DISCOUNT_PERCENT: 10,
        TOKEN_PRICE: 0,
        REFRESH_ALERTS: false,
        DEBUG: false,
        FACTION: "all",
        DISCORD_ALERTS_ENABLED: false,
        TELEGRAM_ALERTS_ENABLED: true,
        IN_APP_ALERTS_ENABLED: false,
        ALERT_SOUND_ENABLED: false,
        ALERT_SOUND_VOLUME: 70,
        ALERT_SOUND_FILE: "",
        MAX_IN_APP_ALERTS: 120,
        MAX_TELEGRAM_MESSAGES_PER_30_SECONDS: 20,
        VENDOR_SNIPES_ENABLED: false,
        MARKET_SCAN_ALERTS_ENABLED: true,
        MARKET_SCAN_MIN_DISCOUNT_PERCENT: 20,
        MARKET_SCAN_MIN_PROFIT_COPPER: 1000000,
        MARKET_SCAN_MIN_SALE_RATE_PERCENT: 1,
        MARKET_SCAN_MAX_BUYOUT_COPPER: 0,
        MARKET_SCAN_RESULT_LIMIT: 200,
        MIN_VENDOR_PROFIT_COPPER: 0,
        MIN_VENDOR_TOTAL_PROFIT_COPPER: 0,
        RUN_SCAN_ON_OPEN: true,
        AUTO_REFRESH_MARKET_DATA: true,
      }
    )
    const normalized = normalizeMegaData(defaultData)
    writeJson(FILES.megaData, normalized)
    saveBackup("megaData", normalized)
    return normalized
  })

  ipcMain.handle("reset-items", () => {
    const normalized = normalizeKV({})
    writeJson(FILES.desiredItems, normalized)
    saveBackup("desiredItems", normalized)
    return normalized
  })

  ipcMain.handle("reset-ilvl", () => {
    const normalized = normalizeIlvlRules([])
    writeJson(FILES.ilvlList, normalized)
    saveBackup("ilvlList", normalized)
    return normalized
  })

  ipcMain.handle("reset-pet-ilvl", () => {
    const normalized = normalizePetIlvlRules([])
    writeJson(FILES.petIlvlList, normalized)
    saveBackup("petIlvlList", normalized)
    return normalized
  })

  // Navigation handlers
  ipcMain.handle("can-go-back", () => {
    return mainWindow?.webContents.canGoBack() || false
  })

  ipcMain.handle("can-go-forward", () => {
    return mainWindow?.webContents.canGoForward() || false
  })

  ipcMain.handle("go-back", () => {
    if (mainWindow?.webContents.canGoBack()) {
      mainWindow.webContents.goBack()
    }
    return mainWindow?.webContents.canGoBack() || false
  })

  ipcMain.handle("go-forward", () => {
    if (mainWindow?.webContents.canGoForward()) {
      mainWindow.webContents.goForward()
    }
    return mainWindow?.webContents.canGoForward() || false
  })

  // Write log to file (for renderer logs)
  ipcMain.handle("write-log", (_event, line) => {
    if (logFileStream) {
      logFileStream.write(line)
    }
    return { success: true }
  })

  ipcMain.handle("load-realm-updates", () => {
    return readJson(FILES.realmUpdates, {})
  })

  ipcMain.handle("import-json", async (_event, { target }) => {
    const targetPath = FILES[target]
    if (!targetPath) return { error: "Unknown target" }
    const res = await dialog.showOpenDialog({
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    })
    if (res.canceled || !res.filePaths.length) return { canceled: true }
    const src = res.filePaths[0]
    let data = readJson(src, null)
    if (data === null) return { error: "Failed to read JSON" }

    // Validate pet ilvl format before importing
    if (target === "petIlvlList") {
      // Check if it's the legacy format (object with numeric keys) and convert it
      if (data && typeof data === "object" && !Array.isArray(data)) {
        const keys = Object.keys(data)
        if (keys.length > 0 && keys.every((k) => !Number.isNaN(Number(k)))) {
          // Convert legacy format to new format with validation
          const converted = keys
            .map((key) => {
              const petID = Number(key)
              const price = Number(data[key])
              // Validate pet ID range (1-10000)
              if (
                Number.isNaN(petID) ||
                petID < 1 ||
                petID > 10000 ||
                Number.isNaN(price) ||
                price <= 0
              ) {
                return null
              }
              return {
                petID,
                price,
                minLevel: 1,
                minQuality: -1,
                excludeBreeds: [],
              }
            })
            .filter((rule) => rule !== null)
          data = converted
        }
      }

      // Must be an array
      if (!Array.isArray(data)) {
        return {
          error:
            'Invalid format. Expected an array of pet rules: [{"petID": 183, "price": 100000, ...}]',
        }
      }

      // Validate and filter rules, collecting invalid ones
      const validRules = []
      const invalidCount = { count: 0 }

      for (let i = 0; i < data.length; i++) {
        const rule = data[i]
        if (!rule || typeof rule !== "object") {
          invalidCount.count++
          continue
        }

        // Check required fields
        if (rule.petID === undefined || rule.petID === null) {
          invalidCount.count++
          continue
        }

        if (rule.price === undefined || rule.price === null) {
          invalidCount.count++
          continue
        }

        // Validate types and ranges
        const petID = Number(rule.petID)
        const price = Number(rule.price)
        const minLevel = Number(rule.minLevel ?? 1)
        const minQuality = Number(rule.minQuality ?? -1)
        const excludeBreeds = Array.isArray(rule.excludeBreeds)
          ? rule.excludeBreeds
              .map((b) => Number(b))
              .filter((b) => !Number.isNaN(b))
          : []

        // Validate pet ID range (1-10000)
        if (Number.isNaN(petID) || petID < 1 || petID > 10000) {
          invalidCount.count++
          continue
        }

        // Validate price
        if (Number.isNaN(price) || price <= 0) {
          invalidCount.count++
          continue
        }

        // Validate minLevel (1-25)
        if (Number.isNaN(minLevel) || minLevel < 1 || minLevel > 25) {
          invalidCount.count++
          continue
        }

        // Validate minQuality (-1 to 3)
        if (Number.isNaN(minQuality) || minQuality < -1 || minQuality > 3) {
          invalidCount.count++
          continue
        }

        // All validations passed, add to valid rules
        validRules.push({
          petID,
          price,
          minLevel,
          minQuality,
          excludeBreeds,
        })
      }

      // If no valid rules found, return error
      if (validRules.length === 0) {
        return {
          error: "No valid pet rules found. All rules were invalid.",
        }
      }

      // Use filtered valid rules
      data = validRules

      // Log warning if some rules were filtered
      if (invalidCount.count > 0) {
        const logMsg = `[IMPORT] Filtered out ${invalidCount.count} invalid pet rule(s), imported ${validRules.length} valid rule(s)\n`
        console.log(logMsg.trim())
        sendToLogPanel(logMsg)
      }
    }

    writeJson(targetPath, data)
    saveBackup(target, data)
    return { data }
  })

  ipcMain.handle("export-json", async (_event, { target }) => {
    const targetPath = FILES[target]
    if (!targetPath) return { error: "Unknown target" }
    const res = await dialog.showSaveDialog({
      defaultPath: path.basename(targetPath),
      filters: [{ name: "JSON", extensions: ["json"] }],
    })
    if (res.canceled || !res.filePath) return { canceled: true }
    const data = readJson(targetPath, null)
    if (data === null) return { error: "Failed to read source JSON" }
    writeJson(res.filePath, data)
    return { exported: res.filePath }
  })

  ipcMain.handle("list-backups", (_event, { target }) => {
    try {
      if (!fs.existsSync(BACKUP_DIR)) {
        return { backups: [] }
      }
      const files = fs.readdirSync(BACKUP_DIR)
      const backupPatterns = {
        megaData: /^(\d+)_mega_data\.json$/,
        desiredItems: /^(\d+)_desired_items\.json$/,
        ilvlList: /^(\d+)_desired_ilvl_list\.json$/,
        petIlvlList: /^(\d+)_desired_pet_ilvl_list\.json$/,
      }
      const pattern = backupPatterns[target]
      if (!pattern) {
        return { error: "Unknown target", backups: [] }
      }
      const backupFiles = files
        .filter((file) => pattern.test(file))
        .map((file) => {
          const match = file.match(pattern)
          if (!match) return null
          const timestamp = parseInt(match[1], 10)
          // Parse timestamp: YYYYMMDDHH
          const year = Math.floor(timestamp / 1_000_000)
          const month = Math.floor((timestamp % 1_000_000) / 10_000)
          const day = Math.floor((timestamp % 10_000) / 100)
          const hour = timestamp % 100
          const date = new Date(year, month - 1, day, hour)
          return {
            filename: file,
            timestamp,
            date: date.toISOString(),
            displayDate: date.toLocaleString(),
          }
        })
        .filter((item) => item !== null)
        .sort((a, b) => b.timestamp - a.timestamp) // Most recent first

      return { backups: backupFiles }
    } catch (err) {
      console.error("Failed to list backups:", err)
      return { error: err.message, backups: [] }
    }
  })

  ipcMain.handle("restore-backup", (_event, { target, filename }) => {
    try {
      // Sanitize filename to prevent path traversal
      if (
        !filename ||
        filename.includes("..") ||
        filename.includes("/") ||
        filename.includes("\\") ||
        filename.includes("\0")
      ) {
        return { error: "Invalid filename" }
      }
      // Normalize and validate path
      const normalizedFilename = path.basename(filename)
      const backupPath = path.join(BACKUP_DIR, normalizedFilename)
      const resolvedPath = path.resolve(backupPath)
      const resolvedBackupDir = path.resolve(BACKUP_DIR)
      if (!resolvedPath.startsWith(resolvedBackupDir)) {
        return { error: "Invalid backup path" }
      }
      if (!fs.existsSync(backupPath)) {
        return { error: "Backup file not found" }
      }
      const data = readJson(backupPath, null)
      if (data === null) {
        return { error: "Failed to read backup file" }
      }
      const targetPath = FILES[target]
      if (!targetPath) {
        return { error: "Unknown target" }
      }
      writeJson(targetPath, data)
      const logMsg = `[RESTORE] Restored ${filename} to ${path.basename(
        targetPath
      )}\n`
      console.log(logMsg.trim())
      sendToLogPanel(logMsg)
      return { success: true, data }
    } catch (err) {
      console.error("Failed to restore backup:", err)
      return { error: err.message }
    }
  })

  const launchMega = (
    debugRun = false,
    startupCheck = false,
    vendorOnly = false
  ) => {
    if (alertsProcess) {
      return { alreadyRunning: true }
    }

    const sendExit = (code, worker) => {
      if (worker && alertsProcess !== worker) return
      BrowserWindow.getAllWindows().forEach((win) =>
        win.webContents.send("mega-exit", code)
      )
      alertsProcess = null
    }

    try {
      const worker = new Worker(path.join(__dirname, "mega-worker.js"), {
        workerData: {
          dataDir: DATA_DIR,
          staticDir: STATIC_DIR,
          options: { debug: debugRun, startupCheck, vendorOnly },
        },
      })
      alertsProcess = worker
      worker.on("message", (message) => {
        if (message?.type === "log") {
          emitLogMessage(message.line)
        } else if (message?.type === "alert-embed") {
          BrowserWindow.getAllWindows().forEach((win) =>
            win.webContents.send("mega-alert-embed", message.embed)
          )
        } else if (message?.type === "realm-update") {
          BrowserWindow.getAllWindows().forEach((win) =>
            win.webContents.send("realm-update", message.update)
          )
        } else if (message?.type === "complete") {
          sendExit(0, worker)
        } else if (message?.type === "error") {
          emitLogMessage(`Error in mega alerts: ${message.error}\n`)
          if (message.stack) emitLogMessage(`${message.stack}\n`)
          sendExit(1, worker)
        }
      })
      worker.on("error", (error) => {
        emitLogMessage(`Error in mega alerts: ${error.message || error}\n`)
        sendExit(1, worker)
      })
      worker.on("exit", (code) => sendExit(code, worker))
      return { started: true }
    } catch (err) {
      alertsProcess = null
      emitLogMessage(`Error launching alerts: ${err.message || err}\n`)
      if (err.stack) emitLogMessage(`${err.stack}\n`)
      sendExit(1)
      return { error: err.message || String(err) }
    }
  }

  const requestCondensedAlertCycle = (details = {}) => {
    if (!activeCondensedMonitorId) return
    BrowserWindow.getAllWindows().forEach((win) =>
      win.webContents.send("condensed-alert-cycle", {
        monitorId: activeCondensedMonitorId,
        ...details,
      })
    )
  }

  const checkCondensedFeedWindow = () => {
    if (!activeCondensedMonitorId) return
    const config = normalizeMegaData(readJson(FILES.megaData, {}))
    const lastBlizzardUpdate = latestBlizzardUpdateTime(
      readJson(FILES.realmUpdates, {}),
      config.WOW_REGION
    )
    if (!isFeedPollingWindow(Date.now(), lastBlizzardUpdate)) return
    requestCondensedAlertCycle({
      reason: "scheduled-feed-window",
      lastBlizzardUpdateAt: lastBlizzardUpdate
        ? new Date(lastBlizzardUpdate).toISOString()
        : "",
    })
  }

  ipcMain.handle("run-mega", () => {
    if (alertsProcess) return { alreadyRunning: true }
    const scenarios = normalizeAlertScenarios(
      readJson(FILES.alertScenarios, [])
    )
    const hasEnabledScenario = scenarios.some(
      (scenario) => scenario.enabled !== false
    )
    if (!hasEnabledScenario) {
      return {
        error: "Enable at least one saved Alert Scenario in Market Scan.",
      }
    }
    activeCondensedMonitorId = `${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`
    alertsProcess = "condensed"
    condensedAlertTimer = setInterval(checkCondensedFeedWindow, 30 * 1000)
    setTimeout(
      () => requestCondensedAlertCycle({ reason: "initial", initial: true }),
      0
    )
    emitLogMessage(
      "Started condensed alerts. AAA will check every 30 seconds from 59 to 61 minutes after Blizzard's latest update, refresh AH and TSM data when available, and emit at most one Market alert and one Vendoring alert per cycle.\n"
    )
    return { started: true, monitorId: activeCondensedMonitorId }
  })
  ipcMain.handle("send-condensed-alerts", async (_event, payload = {}) => {
    if (
      !activeCondensedMonitorId ||
      payload.monitorId !== activeCondensedMonitorId
    ) {
      return { ignored: true, reason: "monitor-stopped" }
    }
    const embeds = (Array.isArray(payload.embeds) ? payload.embeds : []).slice(
      0,
      2
    )
    if (!embeds.length) return { sent: 0 }
    const config = normalizeMegaData(readJson(FILES.megaData, {}))
    const megaAlerts = require(path.join(__dirname, "mega-alerts.js"))
    for (const embed of embeds) {
      if (config.IN_APP_ALERTS_ENABLED) {
        BrowserWindow.getAllWindows().forEach((win) =>
          win.webContents.send("mega-alert-embed", embed)
        )
      }
      await megaAlerts.sendTelegramEmbed(
        config.TELEGRAM_BOT_TOKEN,
        config.TELEGRAM_CHAT_ID,
        embed,
        config.TELEGRAM_ALERTS_ENABLED
      )
    }
    return { sent: embeds.length }
  })
  ipcMain.handle("run-debug-scan", () => launchMega(true))
  ipcMain.handle("run-vendor-scan", () => launchMega(false, false, true))
  ipcMain.handle("run-startup-realm-check", () => launchMega(false, true))

  ipcMain.handle("stop-mega", async () => {
    if (activeCondensedMonitorId) {
      if (condensedAlertTimer) clearInterval(condensedAlertTimer)
      condensedAlertTimer = null
      activeCondensedMonitorId = ""
      alertsProcess = null
      BrowserWindow.getAllWindows().forEach((win) =>
        win.webContents.send("mega-exit", 0)
      )
      emitLogMessage("Stopped condensed alerts.\n")
      return { stopped: true }
    }
    if (alertsProcess instanceof Worker) {
      const worker = alertsProcess
      try {
        worker.postMessage({ type: "stop" })
        await Promise.race([
          new Promise((resolve) => worker.once("exit", resolve)),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ])
        if (alertsProcess === worker) {
          await worker.terminate()
          alertsProcess = null
          BrowserWindow.getAllWindows().forEach((win) =>
            win.webContents.send("mega-exit", 0)
          )
        }
      } catch (err) {
        console.error("Error stopping alerts:", err)
        alertsProcess = null
      }
    }
    return { stopped: true }
  })

  // Onboarding / settings validation helpers. These run in the main process
  // so they aren't subject to renderer CORS restrictions.
  ipcMain.handle(
    "validate-blizzard-credentials",
    async (_event, { clientId, clientSecret }) => {
      try {
        const response = await fetch("https://oauth.battle.net/token", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Authorization: `Basic ${Buffer.from(
              `${clientId}:${clientSecret}`
            ).toString("base64")}`,
          },
          body: "grant_type=client_credentials",
        })
        if (!response.ok) {
          return {
            valid: false,
            error: `Blizzard rejected these credentials (${response.status}).`,
          }
        }
        const data = await response.json()
        return { valid: Boolean(data.access_token) }
      } catch (err) {
        return { valid: false, error: err.message || String(err) }
      }
    }
  )

  ipcMain.handle("detect-telegram-chat-id", async (_event, { botToken }) => {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/getUpdates`
      )
      if (!response.ok) {
        return {
          error: `Telegram rejected this bot token (${response.status}).`,
        }
      }
      const data = await response.json()
      const results = data.result || []
      if (results.length === 0) {
        return { chatId: null }
      }
      const last = results[results.length - 1]
      const chatId = last.message?.chat?.id ?? last.channel_post?.chat?.id
      return { chatId: chatId ? String(chatId) : null }
    } catch (err) {
      return { error: err.message || String(err) }
    }
  })

  ipcMain.handle("send-telegram-test", async (_event, { botToken, chatId }) => {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: String(chatId).trim(),
            text: "Azeroth Auction Assassin: Telegram alerts are working!",
            disable_web_page_preview: true,
          }),
        }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result.ok) {
        return {
          success: false,
          error:
            result.description ||
            `Telegram rejected the test message (${response.status}).`,
        }
      }
      return { success: true }
    } catch (err) {
      return { success: false, error: err.message || String(err) }
    }
  })

  // Realm list handlers
  ipcMain.handle("load-realm-lists", () => {
    const lists = {}
    for (const [region, filePath] of Object.entries(REALM_FILES)) {
      lists[region] = readJson(filePath, {})
    }
    return lists
  })

  ipcMain.handle(
    "scan-tsm-market",
    async (_event, { region, itemId, forceRefresh = false }) => {
      const normalizedRegion = String(region || "").toUpperCase()
      const realmFile = REALM_FILES[normalizedRegion]
      if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
      try {
        return await queueDataTask(`tsm-data:${normalizedRegion}`, () =>
          runDataWorker("scan-tsm-market", {
            region: normalizedRegion,
            itemId,
            realms: readJson(realmFile, {}),
            dataDir: DATA_DIR,
            forceRefresh: Boolean(forceRefresh),
          })
        )
      } catch (error) {
        return { error: error.message || String(error) }
      }
    }
  )

  ipcMain.handle("scan-tsm-deals", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      const result = await queueDataTask(`tsm-data:${normalizedRegion}`, () =>
        runDataWorker("scan-tsm-deals", {
          region: normalizedRegion,
          realms: readJson(realmFile, {}),
          dataDir: DATA_DIR,
          minDiscountPercent: payload.minDiscountPercent,
          minProfitCopper: payload.minProfitCopper,
          minSaleRate: payload.minSaleRate,
          maxBuyoutCopper: payload.maxBuyoutCopper,
          includeItemIds: payload.includeItemIds,
          itemDiscountOverrides: payload.itemDiscountOverrides,
          limit: payload.limit,
        })
      )
      const itemNames = readJson(path.join(STATIC_DIR, "item_names.json"), {})
      result.deals = (result.deals || []).map((deal) => ({
        ...deal,
        itemName:
          itemNames[String(deal.itemId)] ||
          deal.itemName ||
          `Item ${deal.itemId}`,
      }))
      return result
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("scan-market-shopping-list", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      const result = await queueDataTask(
        `shopping-list:${normalizedRegion}:${payload.mode || "items"}`,
        () =>
          runDataWorker("scan-market-shopping-list", {
            region: normalizedRegion,
            realms: readJson(realmFile, {}),
            dataDir: DATA_DIR,
            desiredItems: readJson(FILES.desiredItems, {}),
            petRules: readJson(FILES.petIlvlList, []),
            mode: payload.mode,
            limit: payload.limit,
          })
      )
      const names = readJson(
        path.join(
          STATIC_DIR,
          payload.mode === "pets" ? "pet_names.json" : "item_names.json"
        ),
        {}
      )
      result.results = (result.results || []).map((row) => ({
        ...row,
        ...(payload.mode === "pets"
          ? { petName: names[String(row.petId)] || "" }
          : { itemName: names[String(row.itemId)] || "" }),
      }))
      return result
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("scan-vendor-cache", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      return await queueDataTask(`vendor-scan:${normalizedRegion}`, () =>
        runDataWorker("scan-vendor-cache", {
          region: normalizedRegion,
          realms: readJson(realmFile, {}),
          dataDir: DATA_DIR,
          staticDir: STATIC_DIR,
          minUnitProfitCopper: payload.minUnitProfitCopper,
          minRealmProfitCopper: payload.minRealmProfitCopper,
          limit: payload.limit,
        })
      )
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("browse-current-market", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      return await queueDataTask(`market-browse:${normalizedRegion}`, () =>
        runDataWorker("browse-current-market", {
          region: normalizedRegion,
          realms: readJson(realmFile, {}),
          dataDir: DATA_DIR,
          staticDir: STATIC_DIR,
          query: payload.query,
          classId: payload.classId,
          subclassId: payload.subclassId,
          limit: payload.limit,
        })
      )
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("refresh-item-metadata", async (_event, payload = {}) => {
    const region = String(payload.region || "").toUpperCase()
    const itemId = Number(payload.itemId)
    if (!["NA", "EU"].includes(region) || !Number.isSafeInteger(itemId)) {
      return { error: "A retail region and valid item ID are required." }
    }
    try {
      const result = await refreshBlizzardItemMetadata(region, [itemId])
      const item = result.items[0]
      if (!item) {
        return {
          error: result.errors[0]?.error || "Item metadata was not found.",
        }
      }
      return { success: true, item }
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle(
    "refresh-item-metadata-batch",
    async (_event, payload = {}) => {
      try {
        const result = await refreshBlizzardItemMetadata(
          payload.region,
          payload.itemIds
        )
        return { success: true, ...result }
      } catch (error) {
        return { error: error.message || String(error) }
      }
    }
  )

  ipcMain.handle("capture-market-metrics", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      const desired = Object.keys(readJson(FILES.desiredItems, {})).map(Number)
      const scenarios = readJson(FILES.alertScenarios, [])
      const overrides = scenarios.flatMap((scenario) =>
        Object.keys(scenario.itemDiscountOverrides || {}).map(Number)
      )
      return await queueMarketMetrics(
        normalizedRegion,
        readJson(realmFile, {}),
        [...desired, ...overrides, ...(payload.itemIds || [])]
      )
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("get-market-dashboard", async (_event, payload = {}) => {
    const normalizedRegion = String(payload.region || "").toUpperCase()
    const itemId = Number(payload.itemId)
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile || !Number.isSafeInteger(itemId) || itemId <= 0) {
      return { error: "A valid region and item ID are required." }
    }
    try {
      await queueMarketMetrics(normalizedRegion, readJson(realmFile, {}), [
        itemId,
      ])
      return await runDataWorker("get-market-dashboard", {
        dataDir: DATA_DIR,
        staticDir: STATIC_DIR,
        region: normalizedRegion,
        itemId,
      })
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("get-market-sales-insights", async (_event, payload = {}) => {
    try {
      return await queueDataTask("market-sales-insights", () =>
        runDataWorker("get-market-sales-insights", {
          dataDir: DATA_DIR,
          staticDir: STATIC_DIR,
          region: String(payload.region || "").toUpperCase(),
        })
      )
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("refresh-tsm-market-data", async (_event, { region }) => {
    const normalizedRegion = String(region || "").toUpperCase()
    const realmFile = REALM_FILES[normalizedRegion]
    if (!realmFile) return { error: `Unknown region: ${normalizedRegion}` }
    try {
      const result = await queueDataTask(`tsm-data:${normalizedRegion}`, () =>
        runDataWorker("refresh-tsm-market-data", {
          region: normalizedRegion,
          realms: readJson(realmFile, {}),
          dataDir: DATA_DIR,
          forceRefresh: true,
        })
      )
      const history = readJson(FILES.realmUpdates, {})
      for (const realm of result.realms) {
        const update = {
          source: "TSM",
          dataSetID: `TSM-${realm.connectedRealmId}`,
          connectedRealmId: realm.connectedRealmId,
          dataSetName: realm.names,
          lastUploadTimeRaw: realm.updatedAt || realm.fetchedAt,
          lastUploadUnix: Math.floor(
            new Date(realm.updatedAt || realm.fetchedAt).getTime() / 1000
          ),
          retrievedAt: realm.fetchedAt,
          region: normalizedRegion,
          updated: !realm.cached,
          stale: realm.stale,
          error: realm.error,
        }
        history[`TSM:${normalizedRegion}:${realm.connectedRealmId}`] = update
        BrowserWindow.getAllWindows().forEach((win) =>
          win.webContents.send("realm-update", update)
        )
      }
      writeJson(FILES.realmUpdates, history)
      return {
        success: true,
        updated: result.realms.filter((realm) => !realm.cached).length,
        checked: result.realms.length,
        realms: result.realms,
      }
    } catch (error) {
      return { error: error.message || String(error) }
    }
  })

  ipcMain.handle("save-realm-list", (_event, region, realms) => {
    const filePath = REALM_FILES[region]
    if (!filePath) return { error: "Unknown region" }
    const logMsg = `[SAVE] Saving realm list for ${region} to: ${filePath}\n`
    console.log(logMsg.trim())
    sendToLogPanel(logMsg)
    const normalized = {}
    Object.entries(realms || {}).forEach(([k, v]) => {
      const id = Number(v)
      if (!Number.isNaN(id)) {
        normalized[String(k)] = id
      }
    })
    writeJson(filePath, normalized)
    const successMsg = `[SAVE] Successfully saved realm list for ${region}\n`
    console.log(successMsg.trim())
    sendToLogPanel(successMsg)
    return normalized
  })

  ipcMain.handle("resolve-realm", async (_event, { region, realmName }) => {
    const regionConfig = {
      NA: { host: "us", namespace: "dynamic-us", locale: "en_US" },
      EU: { host: "eu", namespace: "dynamic-eu", locale: "en_GB" },
      NACLASSIC: {
        host: "us",
        namespace: "dynamic-classic-us",
        locale: "en_US",
      },
      EUCLASSIC: {
        host: "eu",
        namespace: "dynamic-classic-eu",
        locale: "en_GB",
      },
      NASODCLASSIC: {
        host: "us",
        namespace: "dynamic-classic1x-us",
        locale: "en_US",
      },
      EUSODCLASSIC: {
        host: "eu",
        namespace: "dynamic-classic1x-eu",
        locale: "en_GB",
      },
    }[region]
    if (!regionConfig) return { error: `Unknown region: ${region}` }

    const slug = String(realmName || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
    if (!slug) return { error: "Enter a realm name first." }

    const credentials = readJson(FILES.megaData, {})
    const clientId = String(credentials.WOW_CLIENT_ID || "").trim()
    const clientSecret = String(credentials.WOW_CLIENT_SECRET || "").trim()
    if (!clientId || !clientSecret) {
      return {
        error: "Save your Blizzard client ID and secret in Settings first.",
      }
    }

    try {
      const tokenResponse = await fetch("https://oauth.battle.net/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(
            `${clientId}:${clientSecret}`
          ).toString("base64")}`,
        },
        body: "grant_type=client_credentials",
      })
      const tokenData = await tokenResponse.json().catch(() => ({}))
      if (!tokenResponse.ok || !tokenData.access_token) {
        return {
          error: `Blizzard authentication failed (${tokenResponse.status}).`,
        }
      }

      const params = new URLSearchParams({
        namespace: regionConfig.namespace,
        locale: regionConfig.locale,
      })
      const url = `https://${
        regionConfig.host
      }.api.blizzard.com/data/wow/realm/${encodeURIComponent(slug)}?${params}`
      const realmResponse = await fetch(url, {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      })
      const realm = await realmResponse.json().catch(() => ({}))
      if (!realmResponse.ok) {
        return {
          error:
            realm.detail ||
            `Blizzard could not find “${realmName}” (${realmResponse.status}).`,
        }
      }

      const connectedHref = realm.connected_realm?.href || ""
      const connectedMatch = connectedHref.match(/connected-realm\/(\d+)/)
      const connectedRealmId = connectedMatch ? Number(connectedMatch[1]) : NaN
      if (!Number.isFinite(connectedRealmId)) {
        return {
          error: "Blizzard returned the realm without a connected-realm ID.",
        }
      }
      return {
        id: connectedRealmId,
        realmId: Number(realm.id),
        name: realm.name || realmName,
        slug: realm.slug || slug,
      }
    } catch (err) {
      return { error: `Realm lookup failed: ${err.message || String(err)}` }
    }
  })

  ipcMain.handle(
    "refresh-realm-auctions",
    async (_event, { region, realmName, connectedRealmId }) => {
      const credentials = readJson(FILES.megaData, {})
      const source = resolveAuctionSource({
        region,
        connectedRealmId,
        realmName,
        faction: credentials.FACTION,
      })
      if (!source) {
        return { error: "A valid auction source is required." }
      }
      const id = source.id

      const clientId = String(credentials.WOW_CLIENT_ID || "").trim()
      const clientSecret = String(credentials.WOW_CLIENT_SECRET || "").trim()
      if (!clientId || !clientSecret) {
        return {
          error: "Save your Blizzard client ID and secret in Settings first.",
        }
      }

      const cachePath = path.join(
        DATA_DIR,
        "realm-auctions",
        `${region}-${id}.json`
      )

      try {
        const previousMetadata = await runDataWorker(
          "read-realm-cache-metadata",
          { cachePath }
        )
        const tokenResponse = await fetch("https://oauth.battle.net/token", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Authorization: `Basic ${Buffer.from(
              `${clientId}:${clientSecret}`
            ).toString("base64")}`,
          },
          body: "grant_type=client_credentials",
        })
        const tokenData = await tokenResponse.json().catch(() => ({}))
        if (!tokenResponse.ok || !tokenData.access_token) {
          return {
            error: `Blizzard authentication failed (${tokenResponse.status}).`,
          }
        }

        const archivedFiles = []
        let lastModified = null
        for (const suffix of source.suffixes) {
          const url = auctionSourceUrl(source, suffix)
          const requestHeaders = {
            Authorization: `Bearer ${tokenData.access_token}`,
          }
          if (
            source.suffixes.length === 1 &&
            previousMetadata?.lastModified &&
            !source.classic
          ) {
            requestHeaders["If-Modified-Since"] = previousMetadata.lastModified
          }
          const response = await fetch(url, {
            headers: requestHeaders,
          })
          if (response.status === 304) {
            return {
              success: true,
              upToDate: true,
              update: readJson(FILES.realmUpdates, {})[`${region}:${id}`],
            }
          }
          const rawText = await response.text()
          if (!response.ok) {
            let data = {}
            try {
              data = JSON.parse(rawText)
            } catch {
              // Preserve the generic HTTP error when the response is not JSON.
            }
            return {
              error:
                data.detail ||
                `Blizzard auction request failed (${response.status}).`,
            }
          }
          const responseRetrievedAt = new Date().toISOString()
          const responseLastModified =
            response.headers.get("last-modified") || ""
          archivedFiles.push(
            await archiveSourceAsync({
              dataDir: DATA_DIR,
              category: [
                "blizzard-auctions",
                region,
                source.isCommodity ? "commodities" : id,
              ],
              sourceName: source.isCommodity
                ? "commodities"
                : suffix
                ? `auctions-${suffix.replace("/", "")}`
                : "auctions",
              extension: ".json",
              content: rawText,
              retrievedAt: responseRetrievedAt,
              metadata: {
                provider: "Blizzard Game Data API",
                sourceUrl: url,
                region,
                connectedRealmId: id,
                realmName: source.displayName,
                auctionSource: source.isCommodity
                  ? "regional-commodities"
                  : "connected-realm",
                factionEndpoint: suffix || "all",
                status: response.status,
                lastModified: responseLastModified,
                byteLength: Buffer.byteLength(rawText, "utf8"),
              },
            })
          )
          lastModified = responseLastModified || lastModified
        }

        const retrievedAt = new Date().toISOString()
        if (
          lastModified &&
          previousMetadata?.lastModified &&
          lastModified === previousMetadata.lastModified
        ) {
          return {
            success: true,
            upToDate: true,
            update: readJson(FILES.realmUpdates, {})[`${region}:${id}`],
          }
        }
        const finalized = await queueRealmFinalize({
          archivePaths: archivedFiles,
          cachePath,
          historyPath: path.join(DATA_DIR, "realm-sale-history.json"),
          region,
          connectedRealmId: id,
          realmNames: [source.displayName],
          retrievedAt,
          lastModified: lastModified || retrievedAt,
        })
        const auctionCount = Number(finalized?.auctionCount || 0)
        const update = {
          source: "Blizzard AH",
          dataSetID: id,
          dataSetName: [source.displayName],
          lastUploadTimeRaw: lastModified || retrievedAt,
          lastUploadUnix: Math.floor(
            new Date(lastModified || retrievedAt).getTime() / 1000
          ),
          retrievedAt,
          region,
          tableName: source.tableName,
          auctionCount,
        }
        const history = readJson(FILES.realmUpdates, {})
        history[`${region}:${id}`] = update
        writeJson(FILES.realmUpdates, history)
        BrowserWindow.getAllWindows().forEach((win) =>
          win.webContents.send("realm-update", update)
        )
        emitLogMessage(
          `Pulled ${auctionCount.toLocaleString()} current auctions for ${
            source.displayName
          }; archived ${archivedFiles.length} source file${
            archivedFiles.length === 1 ? "" : "s"
          }.\n`
        )
        return { success: true, update, archivedFiles }
      } catch (err) {
        return {
          error: `Latest realm pull failed: ${err.message || String(err)}`,
        }
      }
    }
  )

  // Data directory selection handlers
  ipcMain.handle("get-data-dir", () => {
    return DATA_DIR
  })

  ipcMain.handle("get-custom-data-dir", () => {
    const config = loadConfig()
    return config.customDataDir || null
  })

  ipcMain.handle("set-custom-data-dir", async (_event, dirPath) => {
    if (!dirPath) {
      // Clear custom directory - use default
      const config = loadConfig()
      config.customDataDir = null
      saveConfig(config)

      // Refresh all data paths to use the default directory
      refreshDataPaths()

      return { success: true, dataDir: DATA_DIR }
    }

    // Validate directory exists and is writable
    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true })
      }
      // Test write permissions
      const testFile = path.join(dirPath, ".test-write")
      fs.writeFileSync(testFile, "test")
      fs.unlinkSync(testFile)

      const config = loadConfig()
      config.customDataDir = dirPath
      saveConfig(config)

      // Refresh all data paths to use the new directory
      refreshDataPaths()

      const logMsg = `[CONFIG] Custom data directory set to: ${dirPath}\n`
      console.log(logMsg.trim())
      sendToLogPanel(logMsg)

      return { success: true, dataDir: dirPath }
    } catch (err) {
      const errorMsg = `[CONFIG] Failed to set data directory: ${err.message}\n`
      console.error(errorMsg.trim())
      sendToLogPanel(errorMsg)
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle("select-data-dir", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
      title: "Select Data Directory",
    })

    if (result.canceled || !result.filePaths.length) {
      return { canceled: true }
    }

    const selectedDir = result.filePaths[0]

    // Validate directory exists and is writable
    try {
      if (!fs.existsSync(selectedDir)) {
        fs.mkdirSync(selectedDir, { recursive: true })
      }
      // Test write permissions
      const testFile = path.join(selectedDir, ".test-write")
      fs.writeFileSync(testFile, "test")
      fs.unlinkSync(testFile)

      const config = loadConfig()
      config.customDataDir = selectedDir
      saveConfig(config)

      // Refresh all data paths to use the new directory
      refreshDataPaths()

      const logMsg = `[CONFIG] Custom data directory set to: ${selectedDir}\n`
      console.log(logMsg.trim())
      sendToLogPanel(logMsg)

      return { success: true, dataDir: selectedDir }
    } catch (err) {
      const errorMsg = `[CONFIG] Failed to set data directory: ${err.message}\n`
      console.error(errorMsg.trim())
      sendToLogPanel(errorMsg)
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle("select-alert-sound-file", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile"],
      title: "Select Alert Sound File",
      filters: [
        {
          name: "Audio",
          extensions: ["mp3", "wav", "ogg", "m4a", "aac", "flac"],
        },
        { name: "All Files", extensions: ["*"] },
      ],
    })
    if (result.canceled || !result.filePaths.length) {
      return { canceled: true }
    }
    return { filePath: result.filePaths[0] }
  })

  // Zoom level handlers
  ipcMain.handle("get-zoom-level", () => {
    if (!mainWindow) return { zoom: 1.0 }
    const zoomFactor = mainWindow.webContents.getZoomFactor()
    return { zoom: zoomFactor }
  })

  ipcMain.handle("set-zoom-level", (_event, zoomFactor) => {
    if (!mainWindow) return { success: false }
    try {
      mainWindow.webContents.setZoomFactor(zoomFactor)
      return { success: true, zoom: zoomFactor }
    } catch (err) {
      return { success: false, error: err.message }
    }
  })

  // Version check handler
  ipcMain.handle("check-for-updates", async () => {
    try {
      const latestVersion = await getLatestReleaseVersion()
      if (!latestVersion) {
        return { hasUpdate: false, error: "Failed to fetch version" }
      }

      const hasUpdate = compareVersions(latestVersion, CURRENT_VERSION) > 0
      return {
        hasUpdate,
        currentVersion: CURRENT_VERSION,
        latestVersion: hasUpdate ? latestVersion : null,
      }
    } catch (err) {
      console.error("Error checking for updates:", err)
      return { hasUpdate: false, error: err.message }
    }
  })

  // Get app version
  ipcMain.handle("get-app-version", () => {
    return CURRENT_VERSION
  })
}

/**
 * Compare two semantic versions
 * @param {string} v1 - Version 1
 * @param {string} v2 - Version 2
 * @returns {number} 1 if v1 > v2, -1 if v1 < v2, 0 if equal
 */
function compareVersions(v1, v2) {
  const parts1 = v1.split(".").map(Number)
  const parts2 = v2.split(".").map(Number)
  const maxLength = Math.max(parts1.length, parts2.length)

  for (let i = 0; i < maxLength; i++) {
    const part1 = parts1[i] || 0
    const part2 = parts2[i] || 0
    if (part1 > part2) return 1
    if (part1 < part2) return -1
  }
  return 0
}

/**
 * Fetch the latest release version from GitHub
 * @returns {Promise<string|null>} Latest version tag (without 'v' prefix) or null on error
 */
function getLatestReleaseVersion() {
  return new Promise((resolve) => {
    const options = {
      hostname: "api.github.com",
      path: "/repos/ff14-advanced-market-search/AzerothAuctionAssassin/releases/latest",
      method: "GET",
      headers: {
        "User-Agent": "AzerothAuctionAssassin",
        Accept: "application/vnd.github.v3+json",
      },
    }

    const req = https.request(options, (res) => {
      let data = ""

      res.on("data", (chunk) => {
        data += chunk
      })

      res.on("end", () => {
        if (res.statusCode === 200) {
          try {
            const release = JSON.parse(data)
            // Extract version from tag (e.g., "v2.0.0" -> "2.0.0")
            const tag = release.tag_name || ""
            const version = tag.startsWith("v") ? tag.substring(1) : tag
            resolve(version)
          } catch (err) {
            console.error("Error parsing release data:", err)
            resolve(null)
          }
        } else {
          console.error(
            `GitHub API error: ${res.statusCode} ${res.statusMessage}`
          )
          resolve(null)
        }
      })
    })

    req.on("error", (err) => {
      console.error("Error fetching latest release:", err)
      resolve(null)
    })

    req.setTimeout(5000, () => {
      req.destroy()
      console.error("Timeout fetching latest release")
      resolve(null)
    })

    req.end()
  })
}

app.whenReady().then(async () => {
  const startupMsg1 = `[STARTUP] Data directory: ${DATA_DIR}\n`
  const startupMsg2 = `[STARTUP] Static directory: ${STATIC_DIR}\n`
  console.log(startupMsg1.trim())
  console.log(startupMsg2.trim())
  // Ensure data files exist before setting up IPC handlers
  // This prevents race conditions where renderer calls IPC before files exist
  ensureDataFiles()

  // Send startup messages to log panel after window is created
  setTimeout(() => {
    emitLogMessage(startupMsg1)
    emitLogMessage(startupMsg2)
  }, 500) // Small delay to ensure window is ready

  // Create window and set up IPC after files are ready
  createWindow()
  setupIpc()

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on("window-all-closed", () => {
  // Quit the app when all windows are closed (including on macOS)
  app.quit()
})

app.on("before-quit", () => {
  if (alertsProcess instanceof Worker) alertsProcess.terminate().catch(() => {})
  for (const worker of activeDataWorkers) worker.terminate().catch(() => {})
  activeDataWorkers.clear()
  // Close log file stream on app quit
  if (logFileStream) {
    const endMessage = `=== Log ended at ${new Date().toISOString()} ===\n`
    logFileStream.write(endMessage)
    logFileStream.end()
    logFileStream = null
  }
})
