const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("aaa", {
  loadState: () => ipcRenderer.invoke("load-state"),
  saveMegaData: (data) => ipcRenderer.invoke("save-mega-data", data),
  saveItems: (data) => ipcRenderer.invoke("save-items", data),
  saveAlertScenarios: (data) =>
    ipcRenderer.invoke("save-alert-scenarios", data),
  importTsmItems: (data) => ipcRenderer.invoke("import-tsm-items", data),
  parseShoppingListImport: (payload) =>
    ipcRenderer.invoke("parse-shopping-list-import", payload),
  saveIlvl: (data) => ipcRenderer.invoke("save-ilvl", data),
  savePetIlvl: (data) => ipcRenderer.invoke("save-pet-ilvl", data),
  importJson: (target) => ipcRenderer.invoke("import-json", { target }),
  exportJson: (target) => ipcRenderer.invoke("export-json", { target }),
  runMega: () => ipcRenderer.invoke("run-mega"),
  sendCondensedAlerts: (payload) =>
    ipcRenderer.invoke("send-condensed-alerts", payload),
  runDebugScan: () => ipcRenderer.invoke("run-debug-scan"),
  runVendorScan: () => ipcRenderer.invoke("run-vendor-scan"),
  runStartupRealmCheck: () => ipcRenderer.invoke("run-startup-realm-check"),
  stopMega: () => ipcRenderer.invoke("stop-mega"),
  onMegaLog: (callback) => {
    const handler = (_event, line) => callback(line)
    ipcRenderer.on("mega-log", handler)
    return () => ipcRenderer.removeListener("mega-log", handler)
  },
  onMegaAlertEmbed: (callback) => {
    const handler = (_event, embed) => callback(embed)
    ipcRenderer.on("mega-alert-embed", handler)
    return () => ipcRenderer.removeListener("mega-alert-embed", handler)
  },
  onMegaExit: (callback) => {
    const handler = (_event, code) => callback(code)
    ipcRenderer.on("mega-exit", handler)
    return () => ipcRenderer.removeListener("mega-exit", handler)
  },
  onCondensedAlertCycle: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on("condensed-alert-cycle", handler)
    return () => ipcRenderer.removeListener("condensed-alert-cycle", handler)
  },
  loadRealmLists: () => ipcRenderer.invoke("load-realm-lists"),
  loadRealmUpdates: () => ipcRenderer.invoke("load-realm-updates"),
  onRealmUpdate: (callback) => {
    const handler = (_event, update) => callback(update)
    ipcRenderer.on("realm-update", handler)
    return () => ipcRenderer.removeListener("realm-update", handler)
  },
  saveRealmList: (region, realms) =>
    ipcRenderer.invoke("save-realm-list", region, realms),
  resolveRealm: (region, realmName) =>
    ipcRenderer.invoke("resolve-realm", { region, realmName }),
  refreshRealmAuctions: (region, realmName, connectedRealmId) =>
    ipcRenderer.invoke("refresh-realm-auctions", {
      region,
      realmName,
      connectedRealmId,
    }),
  scanTsmMarket: (region, itemId, forceRefresh = false) =>
    ipcRenderer.invoke("scan-tsm-market", {
      region,
      itemId,
      forceRefresh,
    }),
  scanTsmDeals: (payload) => ipcRenderer.invoke("scan-tsm-deals", payload),
  queryAuctionHouse: (payload) =>
    ipcRenderer.invoke("query-auction-house", payload),
  saveShoppingLists: (payload) =>
    ipcRenderer.invoke("save-shopping-lists", payload),
  browseCurrentMarket: (payload) =>
    ipcRenderer.invoke("browse-current-market", payload),
  refreshItemMetadata: (payload) =>
    ipcRenderer.invoke("refresh-item-metadata", payload),
  refreshItemMetadataBatch: (payload) =>
    ipcRenderer.invoke("refresh-item-metadata-batch", payload),
  captureMarketMetrics: (payload) =>
    ipcRenderer.invoke("capture-market-metrics", payload),
  getMarketDashboard: (payload) =>
    ipcRenderer.invoke("get-market-dashboard", payload),
  getMarketSalesInsights: (payload) =>
    ipcRenderer.invoke("get-market-sales-insights", payload),
  scanMarketShoppingList: (payload) =>
    ipcRenderer.invoke("scan-market-shopping-list", payload),
  scanVendorCache: (payload) =>
    ipcRenderer.invoke("scan-vendor-cache", payload),
  refreshTsmMarketData: (region) =>
    ipcRenderer.invoke("refresh-tsm-market-data", { region }),
  resetMegaData: () => ipcRenderer.invoke("reset-mega-data"),
  resetItems: () => ipcRenderer.invoke("reset-items"),
  resetIlvl: () => ipcRenderer.invoke("reset-ilvl"),
  resetPetIlvl: () => ipcRenderer.invoke("reset-pet-ilvl"),
  canGoBack: () => ipcRenderer.invoke("can-go-back"),
  canGoForward: () => ipcRenderer.invoke("can-go-forward"),
  goBack: () => ipcRenderer.invoke("go-back"),
  goForward: () => ipcRenderer.invoke("go-forward"),
  writeLog: (line) => ipcRenderer.invoke("write-log", line),
  getDataDir: () => ipcRenderer.invoke("get-data-dir"),
  getCustomDataDir: () => ipcRenderer.invoke("get-custom-data-dir"),
  selectDataDir: () => ipcRenderer.invoke("select-data-dir"),
  selectAlertSoundFile: () => ipcRenderer.invoke("select-alert-sound-file"),
  setCustomDataDir: (dirPath) =>
    ipcRenderer.invoke("set-custom-data-dir", dirPath),
  getZoomLevel: () => ipcRenderer.invoke("get-zoom-level"),
  setZoomLevel: (zoomFactor) =>
    ipcRenderer.invoke("set-zoom-level", zoomFactor),
  onZoomChanged: (callback) => {
    const handler = (_event, zoomFactor) => callback(zoomFactor)
    ipcRenderer.on("zoom-changed", handler)
    return () => ipcRenderer.removeListener("zoom-changed", handler)
  },
  onReloadState: (callback) => {
    const handler = () => callback()
    ipcRenderer.on("reload-state", handler)
    return () => ipcRenderer.removeListener("reload-state", handler)
  },
  listBackups: (target) => ipcRenderer.invoke("list-backups", { target }),
  restoreBackup: (target, filename) =>
    ipcRenderer.invoke("restore-backup", { target, filename }),
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  validateBlizzardCredentials: (clientId, clientSecret) =>
    ipcRenderer.invoke("validate-blizzard-credentials", {
      clientId,
      clientSecret,
    }),
  detectTelegramChatId: (botToken) =>
    ipcRenderer.invoke("detect-telegram-chat-id", { botToken }),
  sendTelegramTest: (botToken, chatId) =>
    ipcRenderer.invoke("send-telegram-test", { botToken, chatId }),
})
