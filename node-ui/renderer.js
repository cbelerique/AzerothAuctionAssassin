// Helper function to escape HTML to prevent XSS
function escapeHtml(text) {
  const div = document.createElement("div")
  div.textContent = text
  return div.innerHTML
}

const DEFAULT_MAX_IN_APP_ALERTS = 120
const MAX_IN_APP_ALERTS_HARD_CAP = 5000
const DEFAULT_MAX_TELEGRAM_MESSAGES_PER_30_SECONDS = 20
const MAX_TELEGRAM_MESSAGES_PER_30_SECONDS_HARD_CAP = 1000
const DEFAULT_ALERT_SOUND_VOLUME = 70
const BUILTIN_ALERT_SOUND_GAIN_MULTIPLIER = 2
const ALERTS_VIEW_STORAGE_KEY = "aaa-alerts-view-mode"
const ALERTS_SEARCH_STORAGE_KEY = "aaa-alerts-search-query"

const alertEmbedHistory = []
const vendoringResults = new Map()
const selectedVendoringResults = new Set()
const vendoringSort = { column: "profit", direction: "desc" }

const ALERT_VIEW_MODES = ["sheet", "details"]

const SHEET_COL_PAGE_SIZE = 15
const SHEET_COLUMN_ORDER_STORAGE_KEY = "aaa-alerts-sheet-column-order"
let sheetSearchDebounceTimer = null

function loadSheetColumnOrderFromStorage() {
  try {
    const raw = localStorage.getItem(SHEET_COLUMN_ORDER_STORAGE_KEY)
    if (!raw) return null
    const a = JSON.parse(raw)
    return Array.isArray(a) && a.every((x) => typeof x === "string") ? a : null
  } catch {
    return null
  }
}

function saveSheetColumnOrder(order) {
  try {
    localStorage.setItem(SHEET_COLUMN_ORDER_STORAGE_KEY, JSON.stringify(order))
  } catch {
    // ignore quota / private mode
  }
}

function mergeSavedColumnOrder(rawCols, saved) {
  if (!saved || saved.length === 0) return [...rawCols]
  const set = new Set(rawCols)
  const out = []
  for (const c of saved) {
    if (set.has(c)) {
      out.push(c)
      set.delete(c)
    }
  }
  for (const c of rawCols) {
    if (set.has(c)) out.push(c)
  }
  return out
}

const unifiedSheetState = {
  searchRaw: "",
  sortCol: null,
  sortDir: "asc",
  columnVisible: {},
  sheetColumnOrder: loadSheetColumnOrderFromStorage(),
  numericFilters: [],
  nextFilterId: 1,
  colPage: 0,
  colPanelOpen: false,
  filterPanelOpen: false,
}

function getSheetColumnsOrdered(allRows) {
  const rawCols = collectSheetColumns(allRows)
  if (rawCols.length === 0) {
    return []
  }
  const merged = mergeSavedColumnOrder(
    rawCols,
    unifiedSheetState.sheetColumnOrder
  )
  unifiedSheetState.sheetColumnOrder = merged
  return merged
}

function loadStoredAlertsViewMode() {
  const v = localStorage.getItem(ALERTS_VIEW_STORAGE_KEY)
  if (ALERT_VIEW_MODES.includes(v)) {
    return v
  }
  if (v === "table") {
    return "details"
  }
  if (v === "cards" || v === "discord") {
    return "details"
  }
  return "sheet"
}

let alertsViewMode = loadStoredAlertsViewMode()
let alertsStreamSearchRaw = ""
let alertsFindTypeFilter = ""

function loadStoredAlertsSearchQuery() {
  try {
    const v = localStorage.getItem(ALERTS_SEARCH_STORAGE_KEY)
    return typeof v === "string" ? v : ""
  } catch {
    return ""
  }
}

function setStoredAlertsSearchQuery(v) {
  try {
    localStorage.setItem(ALERTS_SEARCH_STORAGE_KEY, v)
  } catch {
    // ignore quota / private mode
  }
}

/**
 * Closing `)` for `[label](url)` when the URL may contain balanced parentheses
 * (regex `[^)\s]+` breaks on the first `)` inside URLs such as item links).
 */
function findMarkdownLinkUrlEnd(str, urlStartIndex) {
  let depth = 0
  for (let i = urlStartIndex; i < str.length; i++) {
    const c = str[i]
    if (c === "(") {
      depth++
    } else if (c === ")") {
      if (depth === 0) {
        return i
      }
      depth--
    }
  }
  return -1
}

function appendInlineFormattedDiscord(container, text) {
  if (!text) return
  const segments = text.split(/(`[^`\n]+`)/g)
  for (const part of segments) {
    if (!part) continue
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      const code = document.createElement("code")
      code.className = "discord-embed-code"
      code.textContent = part.slice(1, -1)
      container.appendChild(code)
      continue
    }
    const boldRe = /\*\*(.+?)\*\*/g
    let last = 0
    let bm
    while ((bm = boldRe.exec(part)) !== null) {
      if (bm.index > last) {
        container.appendChild(
          document.createTextNode(part.slice(last, bm.index))
        )
      }
      const strong = document.createElement("strong")
      strong.textContent = bm[1]
      container.appendChild(strong)
      last = bm.lastIndex
    }
    if (last < part.length) {
      container.appendChild(document.createTextNode(part.slice(last)))
    }
  }
}

function appendRichDiscordText(container, raw) {
  if (raw == null || raw === "") return
  const str = String(raw)
  let i = 0
  while (i < str.length) {
    const openB = str.indexOf("[", i)
    if (openB === -1) {
      appendInlineFormattedDiscord(container, str.slice(i))
      break
    }
    appendInlineFormattedDiscord(container, str.slice(i, openB))
    const closeB = str.indexOf("]", openB + 1)
    if (closeB === -1) {
      appendInlineFormattedDiscord(container, str.slice(openB))
      break
    }
    if (str[closeB + 1] !== "(") {
      appendInlineFormattedDiscord(container, str.slice(openB, closeB + 1))
      i = closeB + 1
      continue
    }
    const urlStart = closeB + 2
    const closeP = findMarkdownLinkUrlEnd(str, urlStart)
    if (closeP === -1) {
      appendInlineFormattedDiscord(container, str.slice(openB))
      break
    }
    const label = str.slice(openB + 1, closeB)
    const url = str.slice(urlStart, closeP).trim()
    if (/^https?:\/\//i.test(url)) {
      const a = document.createElement("a")
      a.href = url
      a.textContent = label
      a.target = "_blank"
      a.rel = "noopener noreferrer"
      a.className = "discord-embed-link"
      container.appendChild(a)
      i = closeP + 1
    } else {
      appendInlineFormattedDiscord(container, str.slice(openB, closeP + 1))
      i = closeP + 1
    }
  }
}

function extractMarkdownLinks(str) {
  const out = []
  const s = String(str)
  let i = 0
  while (i < s.length) {
    const openB = s.indexOf("[", i)
    if (openB === -1) break
    const closeB = s.indexOf("]", openB + 1)
    if (closeB === -1) break
    if (s[closeB + 1] !== "(") {
      i = openB + 1
      continue
    }
    const urlStart = closeB + 2
    const closeP = findMarkdownLinkUrlEnd(s, urlStart)
    if (closeP === -1) {
      i = openB + 1
      continue
    }
    const label = s.slice(openB + 1, closeB)
    const url = s.slice(urlStart, closeP).trim()
    if (/^https?:\/\//i.test(url)) {
      out.push({ label, url })
    }
    i = closeP + 1
  }
  return out
}

function isLineOnlyMarkdownLink(line) {
  const t = line.trim()
  if (!t.startsWith("[") || !t.endsWith(")")) return false
  const closeB = t.indexOf("]", 1)
  if (closeB < 1 || t[closeB + 1] !== "(") return false
  const closeP = findMarkdownLinkUrlEnd(t, closeB + 2)
  return closeP === t.length - 1
}

function fieldDetailBody(value) {
  const lines = String(value).split("\n")
  const kept = []
  for (const line of lines) {
    if (isLineOnlyMarkdownLink(line)) continue
    kept.push(line)
  }
  return kept.join("\n").trim()
}

function parseDescriptionMeta(description) {
  const out = { region: "", realmID: "", realmNames: "" }
  if (!description) return out
  const s = String(description)
  const pick = (re) => {
    const m = s.match(re)
    return m ? m[1].trim() : ""
  }
  out.region =
    pick(/^\s*\*\*region:\*\*\s*(.+)$/im) || pick(/^\s*region:\s*(.+)$/im)
  out.realmID =
    pick(/^\s*\*\*realmID:\*\*\s*(.+)$/im) || pick(/^\s*realmID:\s*(.+)$/im)
  out.realmNames =
    pick(/^\s*\*\*realmNames:\*\*\s*(.+)$/im) ||
    pick(/^\s*realmNames:\s*(.+)$/im)
  return out
}

function isDescriptionMetaLine(line) {
  const t = String(line).trim()
  return (
    /^\*\*region:\*\*/i.test(t) ||
    /^\*\*realmID:\*\*/i.test(t) ||
    /^\*\*realmNames:\*\*/i.test(t) ||
    /^region:/i.test(t) ||
    /^realmID:/i.test(t) ||
    /^realmNames:/i.test(t)
  )
}

/** Drop leading region / realmID / realmNames lines (Discord embed header). */
function removeDescriptionMetaLines(description) {
  if (!description) return ""
  const lines = String(description).split(/\r?\n/)
  const rest = []
  let atHead = true
  for (const line of lines) {
    const empty = line.trim() === ""
    if (atHead) {
      if (empty) continue
      if (isDescriptionMetaLine(line)) continue
      atHead = false
    }
    rest.push(line)
  }
  return rest.join("\n").trim()
}

function descriptionMetaHasValues(meta) {
  return Boolean(
    String(meta?.region || "").trim() ||
      String(meta?.realmID || "").trim() ||
      String(meta?.realmNames || "").trim()
  )
}

/** Structured realm/region lines + remaining description (Discord + Details cards). */
function appendParsedDescriptionMeta(host, rawDescription, descClassName) {
  if (rawDescription == null || rawDescription === "") return
  const metaObj = parseDescriptionMeta(rawDescription)
  const hasMeta = descriptionMetaHasValues(metaObj)
  if (hasMeta) {
    const block = document.createElement("div")
    block.className = "alert-embed-meta-block"
    const defs = [
      ["region", "region"],
      ["realmID", "realmID"],
      ["realmNames", "realmNames"],
    ]
    for (const [key, label] of defs) {
      const v = String(metaObj[key] || "").trim()
      if (!v) continue
      const row = document.createElement("div")
      row.className = "alert-embed-meta-row"
      const kEl = document.createElement("span")
      kEl.className = "alert-embed-meta-key"
      kEl.textContent = `${label}: `
      const vEl = document.createElement("span")
      vEl.className = "alert-embed-meta-val"
      vEl.textContent = v
      row.appendChild(kEl)
      row.appendChild(vEl)
      block.appendChild(row)
    }
    host.appendChild(block)
  }
  const remainder = hasMeta
    ? removeDescriptionMetaLines(rawDescription)
    : String(rawDescription)
  if (remainder.trim()) {
    const desc = document.createElement("div")
    desc.className = descClassName
    appendRichDiscordText(desc, remainder.trim())
    host.appendChild(desc)
  }
}

const LINK_LABEL_TO_COL = {
  "Shopping List": "link_shopping_list",
  "Where to Sell": "link_where_to_sell",
  "Wowhead link": "link_wowhead",
  "Undermine link": "link_undermine",
  "Saddlebag link": "link_saddlebag",
}

function linkLabelToColumnKey(label) {
  if (LINK_LABEL_TO_COL[label]) return LINK_LABEL_TO_COL[label]
  const slug = String(label)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
  return slug ? `link_${slug}` : ""
}

/** Discord-style link column → table header / anchor text (matches in-app alerts). */
const LINK_COLUMN_DISPLAY = {
  link_shopping_list: "Shopping List",
  link_where_to_sell: "Where to Sell",
  link_where_to_search: "Where to Sell",
  link_wowhead: "Wowhead link",
  link_undermine: "Undermine link",
  link_saddlebag: "Saddlebag link",
}

function stripLeadingColonSpace(val) {
  if (val == null) return ""
  let s = String(val).trimStart()
  s = s.replace(/^(?:\s*:\s*)+/, "")
  return s.trimStart()
}

function getSheetColumnHeaderLabel(col) {
  if (col === "time") return "Time"
  if (col === "find_type") return "Find type"
  if (LINK_COLUMN_DISPLAY[col]) return LINK_COLUMN_DISPLAY[col]
  if (col.startsWith("link_")) {
    const slug = col.slice(5)
    return slug
      .split("_")
      .map((p) =>
        p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : ""
      )
      .filter(Boolean)
      .join(" ")
  }
  return col
}

function appendSheetTableCell(td, col, rawVal) {
  td.replaceChildren()
  const cleaned = stripLeadingColonSpace(
    rawVal !== undefined && rawVal !== null ? rawVal : ""
  )
  const trimmed = cleaned.trim()
  if (col.startsWith("link_") && /^https?:\/\//i.test(trimmed)) {
    const a = document.createElement("a")
    a.href = trimmed
    a.textContent =
      LINK_COLUMN_DISPLAY[col] || getSheetColumnHeaderLabel(col) || "Link"
    a.target = "_blank"
    a.rel = "noopener noreferrer"
    a.className = "discord-embed-link alert-sheet-cell-link"
    td.appendChild(a)
    return
  }
  if (col === "time") {
    if (!trimmed) {
      delete td.dataset.sheetTimeIso
      td.textContent = ""
      return
    }
    const d = new Date(trimmed)
    if (!Number.isNaN(d.getTime())) {
      td.dataset.sheetTimeIso = d.toISOString()
      td.textContent = d.toLocaleString()
    } else {
      delete td.dataset.sheetTimeIso
      td.textContent = cleaned
    }
    return
  }
  td.textContent = cleaned
}

function parseFieldKeyValues(text) {
  const o = {}
  for (const line of String(text).split("\n")) {
    if (isLineOnlyMarkdownLink(line)) continue
    const t = line.trim()
    if (!t) continue
    const tick = t.match(/^`([^`]+)`\s*(.*)$/)
    if (tick) {
      const k = tick[1].replace(/:\s*$/, "").trim()
      if (k) o[k] = stripLeadingColonSpace(tick[2].trim())
      continue
    }
    const colon = t.indexOf(":")
    if (colon > 0) {
      const k = t
        .slice(0, colon)
        .trim()
        .replace(/^`+|`+$/g, "")
      const v = stripLeadingColonSpace(t.slice(colon + 1).trim())
      if (k) o[k] = v
    }
  }
  return o
}

const SHEET_COL_ORDER = [
  "find_type",
  "item",
  "total_profit_copper",
  "total_profit",
  "ah_deposit_60pct",
  "quantity",
  "unit_profit",
  "vendor_unit_price",
  "vendor_item_level",
  "unit_buy_price",
  "lot_count",
  "total_purchase",
  "total_vendor_value",
  "buyout_prices",
  "realmNames",
  "time",
  "region",
  "realmID",
  "itemID",
  "petID",
  "ilvl",
  "secondary_stats",
  "tertiary_stats",
  "required_lvl",
  "bonus_ids",
  "target_price",
  "Below_Target",
  "bid_prices",
  "link_shopping_list",
  "link_where_to_sell",
  "link_wowhead",
  "link_undermine",
  "link_saddlebag",
  "title",
  "message",
]

function collectSheetColumns(rows) {
  const set = new Set()
  for (const r of rows) {
    Object.keys(r).forEach((k) => {
      if (!k.startsWith("__")) set.add(k)
    })
  }
  const ordered = []
  for (const c of SHEET_COL_ORDER) {
    if (set.has(c)) ordered.push(c)
  }
  const rest = [...set].filter((c) => !ordered.includes(c)).sort()
  return [...ordered, ...rest]
}

function parseSheetCellNumber(val) {
  if (val == null || val === "") return null
  const s = String(stripLeadingColonSpace(val)).replace(/,/g, "").trim()
  const pct = s.match(/([\d.]+)\s*%/)
  if (pct) {
    const n = parseFloat(pct[1])
    return Number.isFinite(n) ? n : null
  }
  const m = s.match(/-?[\d.]+(?:e[+-]?\d+)?/)
  if (!m) return null
  const n = parseFloat(m[0])
  return Number.isFinite(n) ? n : null
}

/** Min/max for time column filters: ISO-8601, epoch ms/s, or other Date.parse-accepted strings. */
function parseSheetTimeFilterBound(raw) {
  const s = String(raw ?? "").trim()
  if (s === "") return null
  const fromDate = Date.parse(s)
  if (!Number.isNaN(fromDate)) return fromDate
  const n = Number(String(s).replace(/,/g, ""))
  if (!Number.isFinite(n)) return null
  if (n > 1e11 && n < 1e14) return Math.round(n)
  if (n > 1e9 && n < 1e11) return Math.round(n * 1000)
  return null
}

function compareSheetRows(a, b, col, dir) {
  const mul = dir === "desc" ? -1 : 1
  if (col === "time") {
    return ((a.__ts || 0) - (b.__ts || 0)) * mul
  }
  const va = stripLeadingColonSpace(a[col])
  const vb = stripLeadingColonSpace(b[col])
  const na = parseSheetCellNumber(va)
  const nb = parseSheetCellNumber(vb)
  if (na !== null && nb !== null && na !== nb) {
    return (na - nb) * mul
  }
  return (
    String(va ?? "")
      .toLowerCase()
      .localeCompare(String(vb ?? "").toLowerCase()) * mul
  )
}

function rowMatchesSheetSearch(row, q) {
  if (!q) return true
  const ql = q.toLowerCase()
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith("__")) continue
    const s = stripLeadingColonSpace(v).toLowerCase()
    if (s.includes(ql)) return true
  }
  return false
}

function rowPassesNumericFilters(row, filters) {
  for (const f of filters) {
    if (!f || !f.column) continue
    const minS = f.min
    const maxS = f.max
    const minActive = minS !== "" && minS != null && String(minS).trim() !== ""
    const maxActive = maxS !== "" && maxS != null && String(maxS).trim() !== ""
    if (f.column === "time") {
      if (!minActive && !maxActive) continue
      const ts = row.__ts
      if (!ts || Number.isNaN(ts)) return false
      if (minActive) {
        const minMs = parseSheetTimeFilterBound(minS)
        if (minMs != null && ts < minMs) return false
      }
      if (maxActive) {
        const maxMs = parseSheetTimeFilterBound(maxS)
        if (maxMs != null && ts > maxMs) return false
      }
      continue
    }
    const n = parseSheetCellNumber(row[f.column])
    if (n === null) return false
    if (minActive) {
      const min = parseFloat(String(minS).replace(/,/g, ""))
      if (Number.isFinite(min) && n < min) return false
    }
    if (maxActive) {
      const max = parseFloat(String(maxS).replace(/,/g, ""))
      if (Number.isFinite(max) && n > max) return false
    }
  }
  return true
}

function getNumericColumnCandidates(rows, cols) {
  return cols.filter((col) => {
    if (col === "time") {
      return rows.some(
        (r) =>
          (Number(r.__ts) > 0 && !Number.isNaN(Number(r.__ts))) ||
          (r.time != null && String(r.time).trim() !== "")
      )
    }
    if (col.startsWith("link_")) return false
    let num = 0
    let tot = 0
    for (const r of rows) {
      const v = r[col]
      if (v === undefined || v === null || String(v).trim() === "") continue
      tot++
      if (parseSheetCellNumber(v) !== null) num++
    }
    return tot > 0 && num >= Math.min(2, tot)
  })
}

function ensureSheetColumnVisibility(cols) {
  for (const c of cols) {
    if (unifiedSheetState.columnVisible[c] === undefined) {
      unifiedSheetState.columnVisible[c] = true
    }
  }
}

function visibleSheetColumns(allCols) {
  return allCols.filter((c) => unifiedSheetState.columnVisible[c] !== false)
}

function parseBracketValueList(raw) {
  const s = String(raw ?? "").trim()
  if (!s.startsWith("[") || !s.endsWith("]")) return null
  const inner = s.slice(1, -1).trim()
  if (!inner) return []
  return inner
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "")
}

function expandPriceArrayRows(row) {
  const priceCols = ["buyout_prices", "bid_prices"]
  const parsed = {}
  let maxLen = 0
  for (const col of priceCols) {
    const list = parseBracketValueList(row[col])
    if (!list || list.length === 0) continue
    parsed[col] = list
    maxLen = Math.max(maxLen, list.length)
  }
  if (maxLen <= 1) {
    if (maxLen === 1) {
      const one = { ...row }
      for (const [col, list] of Object.entries(parsed)) one[col] = list[0]
      return [one]
    }
    return [row]
  }
  const out = []
  for (let i = 0; i < maxLen; i++) {
    const next = { ...row }
    for (const [col, list] of Object.entries(parsed)) {
      next[col] = list[i] ?? ""
    }
    out.push(next)
  }
  return out
}

function classifyAlertFindType(embed, row = {}) {
  if (row.find_type) {
    return String(row.find_type) === "Items"
      ? "Shopping List"
      : String(row.find_type)
  }
  const title = String(embed?.title || "")
  if (/VENDOR(?:ING| PROFIT)/i.test(title) || row.vendor_unit_price) {
    return "Vendoring"
  }
  if (/MARKET SCAN/i.test(title) || row.market_scan) return "Market Scan"
  if (/TOKEN/i.test(title)) return "Token"
  if (row.petID || row.pet_level) return "Pets"
  if (row.ilvl || row.vendor_item_level) return "BOE Gear"
  return "Shopping List"
}

function embedMatchesFindType(embed, wantedType) {
  if (!wantedType) return true
  const rows = buildSpreadsheetRowsForEmbed(embed)
  return rows.some((row) => row.find_type === wantedType)
}

function buildSpreadsheetRowsForEmbed(embed) {
  const fields = Array.isArray(embed.fields) ? embed.fields : []
  const meta = parseDescriptionMeta(embed.description)
  if (!fields.length) {
    const row = { ...meta }
    if (embed.title) row.title = embed.title
    row.message = String(embed.description || "")
      .replace(/\s*\n\s*/g, " ")
      .trim()
    row.find_type = classifyAlertFindType(embed, row)
    return [row]
  }
  const rows = []
  for (const f of fields) {
    const itemName = String(f.name || "")
      .replace(/^VENDOR\s*•\s*/i, "")
      .trim()
    const row = { ...meta, item: itemName }
    Object.assign(row, parseFieldKeyValues(String(f.value || "")))
    row.find_type = classifyAlertFindType(embed, row)
    for (const { label, url } of extractMarkdownLinks(String(f.value || ""))) {
      const col = linkLabelToColumnKey(label)
      if (col) row[col] = url
    }
    rows.push(...expandPriceArrayRows(row))
  }
  return rows
}

/** ISO string for sheet/CSV data so time filters and exports round-trip reliably. */
function embedTimestampToIso(iso) {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? "" : d.toISOString()
}

/** Localized display for Discord-style footers and detail tables (not for sheet cell data). */
function formatEmbedTimestampDisplay(iso) {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString()
}

/** WoW token price embeds (no item fields); keep out of sheet so columns stay auction-focused. */
function isWowTokenAlertEmbed(embed) {
  const t = embed && embed.title != null ? String(embed.title).trim() : ""
  return /^WoW\s+Token\s+Alert\b/i.test(t)
}

function getAllUnifiedSheetRows() {
  const rows = []
  for (const { embed } of alertEmbedHistory) {
    if (isWowTokenAlertEmbed(embed)) continue
    const timeStr = embedTimestampToIso(embed.timestamp)
    const tsNum =
      embed.timestamp && !Number.isNaN(new Date(embed.timestamp).getTime())
        ? new Date(embed.timestamp).getTime()
        : 0
    const per = buildSpreadsheetRowsForEmbed(embed)
    for (const r of per) {
      const normalized = {
        ...r,
        time: timeStr,
        __ts: tsNum,
      }
      if (
        !alertsFindTypeFilter ||
        normalized.find_type === alertsFindTypeFilter
      ) {
        rows.push(normalized)
      }
    }
  }
  return rows
}

function getAccentColor(embed) {
  const colorNum = embed.color
  return typeof colorNum === "number" && colorNum >= 0
    ? `#${colorNum.toString(16).padStart(6, "0")}`
    : "#5865f2"
}

function createDiscordFooterLine(iso) {
  const ts = formatEmbedTimestampDisplay(iso)
  if (!ts) return null
  const foot = document.createElement("div")
  foot.className = "discord-embed-footer"
  foot.textContent = ts
  return foot
}

/** One Discord-style card: title, description, field grid (like the Discord client). */
function createDiscordFlatGroup(embed, fields) {
  const wrap = document.createElement("div")
  wrap.className = "alert-embed-group alert-embed-discord-flat"
  const card = document.createElement("article")
  card.className = "discord-embed-card discord-embed-flat"
  card.style.setProperty("--embed-accent", getAccentColor(embed))
  if (embed.title) {
    const t = document.createElement("div")
    t.className = "discord-embed-title"
    appendRichDiscordText(t, embed.title)
    card.appendChild(t)
  }
  if (embed.description) {
    appendParsedDescriptionMeta(card, embed.description, "discord-embed-desc")
  }
  if (fields.length) {
    const grid = document.createElement("div")
    grid.className = "discord-embed-fields"
    for (const f of fields) {
      const fieldWrap = document.createElement("div")
      fieldWrap.className = "discord-embed-field"
      if (f.name) {
        const nameEl = document.createElement("div")
        nameEl.className = "discord-embed-field-name"
        appendRichDiscordText(nameEl, f.name)
        fieldWrap.appendChild(nameEl)
      }
      if (f.value != null && f.value !== "") {
        const valEl = document.createElement("div")
        valEl.className = "discord-embed-field-value"
        appendRichDiscordText(valEl, String(f.value))
        fieldWrap.appendChild(valEl)
      }
      grid.appendChild(fieldWrap)
    }
    card.appendChild(grid)
  }
  const foot = createDiscordFooterLine(embed.timestamp)
  if (foot) card.appendChild(foot)
  wrap.appendChild(card)
  return wrap
}

function createAlertTableGroup(embed, fields) {
  const group = document.createElement("div")
  group.className = "alert-table-group"
  const accent = getAccentColor(embed)
  group.style.setProperty("--embed-accent", accent)

  if (embed.title || embed.description) {
    const meta = document.createElement("div")
    meta.className = "alert-table-meta"
    if (embed.title) {
      const th = document.createElement("div")
      th.className = "alert-table-title"
      appendRichDiscordText(th, embed.title)
      meta.appendChild(th)
    }
    if (embed.description) {
      appendParsedDescriptionMeta(meta, embed.description, "alert-table-desc")
    }
    group.appendChild(meta)
  }

  if (!fields.length) {
    if (!embed.title && !embed.description) {
      const empty = document.createElement("div")
      empty.className = "alert-table-empty"
      empty.textContent = "No item rows in this alert."
      group.appendChild(empty)
    }
  } else {
    const table = document.createElement("table")
    table.className = "alert-items-table"
    const thead = document.createElement("thead")
    const hr = document.createElement("tr")
    for (const label of ["Item", "Details", "Links"]) {
      const th = document.createElement("th")
      th.textContent = label
      hr.appendChild(th)
    }
    thead.appendChild(hr)
    table.appendChild(thead)
    const tbody = document.createElement("tbody")
    for (const f of fields) {
      const tr = document.createElement("tr")
      const tdName = document.createElement("td")
      tdName.className = "col-item"
      if (f.name) appendRichDiscordText(tdName, f.name)
      const tdDet = document.createElement("td")
      tdDet.className = "col-details"
      const det = fieldDetailBody(f.value || "")
      if (det) {
        const div = document.createElement("div")
        div.className = "alert-table-details-text"
        appendRichDiscordText(div, det)
        tdDet.appendChild(div)
      }
      const tdLinks = document.createElement("td")
      tdLinks.className = "col-links"
      const links = extractMarkdownLinks(String(f.value || ""))
      if (links.length) {
        const ul = document.createElement("ul")
        ul.className = "alert-link-list"
        for (const { label, url } of links) {
          const li = document.createElement("li")
          const a = document.createElement("a")
          a.href = url
          a.textContent = label || url
          a.target = "_blank"
          a.rel = "noopener noreferrer"
          a.className = "discord-embed-link"
          li.appendChild(a)
          ul.appendChild(li)
        }
        tdLinks.appendChild(ul)
      }
      tr.appendChild(tdName)
      tr.appendChild(tdDet)
      tr.appendChild(tdLinks)
      tbody.appendChild(tr)
    }
    table.appendChild(tbody)
    group.appendChild(table)
  }

  const ts = formatEmbedTimestampDisplay(embed.timestamp)
  if (ts) {
    const tf = document.createElement("div")
    tf.className = "alert-table-ts"
    tf.textContent = ts
    group.appendChild(tf)
  }
  return group
}

function renderNumericFilterPanel(dash) {
  const box = dash.querySelector(".alert-sheet-filter-list")
  if (!box) return
  box.replaceChildren()
  const allRows = getAllUnifiedSheetRows()
  const allCols = getSheetColumnsOrdered(allRows)
  const numericCols = getNumericColumnCandidates(allRows, allCols)

  for (const f of unifiedSheetState.numericFilters) {
    const row = document.createElement("div")
    row.className = "alert-sheet-filter-row"
    row.dataset.filterId = String(f.id)

    const head = document.createElement("div")
    head.className = "alert-sheet-filter-row-head"
    const summary = document.createElement("span")
    summary.className = "alert-sheet-filter-summary"
    const minL = f.min !== "" && f.min != null ? String(f.min) : "—"
    const maxL = f.max !== "" && f.max != null ? String(f.max) : "—"
    summary.textContent = `${getSheetColumnHeaderLabel(
      f.column || "?"
    )} ∈ [${minL}, ${maxL}]`
    const rm = document.createElement("button")
    rm.type = "button"
    rm.className = "ghost alert-sheet-filter-remove"
    rm.textContent = "Remove"
    rm.addEventListener("click", () => {
      unifiedSheetState.numericFilters =
        unifiedSheetState.numericFilters.filter((x) => x.id !== f.id)
      renderNumericFilterPanel(dash)
      refreshUnifiedSheetTable(dash)
    })
    head.appendChild(summary)
    head.appendChild(rm)
    row.appendChild(head)

    const grid = document.createElement("div")
    grid.className = "alert-sheet-filter-grid"
    const sel = document.createElement("select")
    sel.className = "alert-sheet-select"
    const opt0 = document.createElement("option")
    opt0.value = ""
    opt0.textContent = "Column"
    sel.appendChild(opt0)
    for (const c of numericCols) {
      const opt = document.createElement("option")
      opt.value = c
      opt.textContent = getSheetColumnHeaderLabel(c)
      if (f.column === c) opt.selected = true
      sel.appendChild(opt)
    }
    const minIn = document.createElement("input")
    minIn.type = "text"
    minIn.className = "alert-sheet-filter-input"
    minIn.value = f.min != null ? String(f.min) : ""
    const maxIn = document.createElement("input")
    maxIn.type = "text"
    maxIn.className = "alert-sheet-filter-input"
    maxIn.value = f.max != null ? String(f.max) : ""
    const syncRangeFilterPlaceholders = () => {
      if (f.column === "time") {
        minIn.placeholder = "From (copy Time cell, ISO, or epoch ms)"
        maxIn.placeholder = "To (optional)"
      } else {
        minIn.placeholder = "Min (optional)"
        maxIn.placeholder = "Max (optional)"
      }
    }
    syncRangeFilterPlaceholders()
    sel.addEventListener("change", () => {
      f.column = sel.value
      syncRangeFilterPlaceholders()
      summary.textContent = `${getSheetColumnHeaderLabel(f.column || "?")} ∈ [${
        f.min !== "" && f.min != null ? String(f.min) : "—"
      }, ${f.max !== "" && f.max != null ? String(f.max) : "—"}]`
      refreshUnifiedSheetTable(dash)
    })
    minIn.addEventListener("input", () => {
      f.min = minIn.value
      summary.textContent = `${getSheetColumnHeaderLabel(f.column || "?")} ∈ [${
        f.min !== "" && f.min != null ? String(f.min) : "—"
      }, ${f.max !== "" && f.max != null ? String(f.max) : "—"}]`
      refreshUnifiedSheetTable(dash)
    })
    maxIn.addEventListener("input", () => {
      f.max = maxIn.value
      summary.textContent = `${getSheetColumnHeaderLabel(f.column || "?")} ∈ [${
        f.min !== "" && f.min != null ? String(f.min) : "—"
      }, ${f.max !== "" && f.max != null ? String(f.max) : "—"}]`
      refreshUnifiedSheetTable(dash)
    })
    grid.appendChild(sel)
    grid.appendChild(minIn)
    grid.appendChild(maxIn)
    row.appendChild(grid)
    box.appendChild(row)
  }
}

function renderColumnControlPanel(dash) {
  const box = dash.querySelector(".alert-sheet-col-checkboxes")
  const pageLabel = dash.querySelector(".alert-sheet-col-page-label")
  if (!box || !pageLabel) return
  const allRows = getAllUnifiedSheetRows()
  const allCols = getSheetColumnsOrdered(allRows)
  ensureSheetColumnVisibility(allCols)
  const totalPages = Math.max(
    1,
    Math.ceil(allCols.length / SHEET_COL_PAGE_SIZE)
  )
  if (unifiedSheetState.colPage >= totalPages) {
    unifiedSheetState.colPage = totalPages - 1
  }
  const start = unifiedSheetState.colPage * SHEET_COL_PAGE_SIZE
  const slice = allCols.slice(start, start + SHEET_COL_PAGE_SIZE)
  box.replaceChildren()
  for (const col of slice) {
    const lab = document.createElement("label")
    lab.className = "alert-sheet-col-check"
    const cb = document.createElement("input")
    cb.type = "checkbox"
    cb.checked = unifiedSheetState.columnVisible[col] !== false
    cb.addEventListener("change", () => {
      unifiedSheetState.columnVisible[col] = cb.checked
      refreshUnifiedSheetTable(dash)
    })
    lab.appendChild(cb)
    lab.appendChild(
      document.createTextNode(` ${getSheetColumnHeaderLabel(col)}`)
    )
    box.appendChild(lab)
  }
  pageLabel.textContent = `Page ${
    unifiedSheetState.colPage + 1
  } of ${totalPages}`
}

function computeUnifiedSheetDisplay() {
  const allRows = getAllUnifiedSheetRows()
  const allCols = getSheetColumnsOrdered(allRows)
  ensureSheetColumnVisibility(allCols)
  const q = unifiedSheetState.searchRaw.trim()
  let working = allRows.filter((r) => rowMatchesSheetSearch(r, q))
  working = working.filter((r) =>
    rowPassesNumericFilters(r, unifiedSheetState.numericFilters)
  )
  working = working.filter((row) =>
    Object.keys(row).some((k) => {
      if (k.startsWith("__")) return false
      const v = row[k]
      if (v === undefined || v === null) return false
      return String(v).trim() !== ""
    })
  )
  const sortCol = unifiedSheetState.sortCol
  const sortDir = unifiedSheetState.sortDir
  if (sortCol && allCols.includes(sortCol)) {
    working = [...working].sort((a, b) =>
      compareSheetRows(a, b, sortCol, sortDir)
    )
  }
  const cols = visibleSheetColumns(allCols)
  return { allRows, allCols, working, cols }
}

function csvEscapeField(val) {
  let s = String(val ?? "")
  if (/^[\t\r ]*[=+\-@]/.test(s)) {
    s = `'${s}`
  }
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function sheetCellPlainExport(col, rawVal) {
  const cleaned = stripLeadingColonSpace(
    rawVal !== undefined && rawVal != null ? rawVal : ""
  )
  const trimmed = cleaned.trim()
  if (col.startsWith("link_") && /^https?:\/\//i.test(trimmed)) return trimmed
  return cleaned
}

function downloadUnifiedSheetAsCsv() {
  const { allRows, working, cols } = computeUnifiedSheetDisplay()
  if (!cols.length) {
    showToast(
      "No columns to export — use Column controls or add alerts first.",
      "error"
    )
    return
  }
  const headerLine = cols
    .map((c) => csvEscapeField(getSheetColumnHeaderLabel(c)))
    .join(",")
  const lines = [headerLine]
  for (const row of working) {
    lines.push(
      cols.map((c) => csvEscapeField(sheetCellPlainExport(c, row[c]))).join(",")
    )
  }
  const blob = new Blob(["\ufeff", lines.join("\r\n")], {
    type: "text/csv;charset=utf-8",
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `aaa-alerts-${new Date()
    .toISOString()
    .slice(0, 19)
    .replace(/:/g, "-")}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function getLocalHourRangeMs() {
  const now = new Date()
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    0,
    0,
    0
  )
  const end = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    59,
    59,
    999
  )
  return { startMs: start.getTime(), endMs: end.getTime() }
}

function syncSheetFilterPanelFromState(root) {
  const filterPanel = root.querySelector(".alert-sheet-filter-panel")
  const btnFilter = root.querySelector("#aaa-sheet-toggle-filter")
  if (filterPanel) filterPanel.hidden = !unifiedSheetState.filterPanelOpen
  if (btnFilter) {
    btnFilter.textContent = unifiedSheetState.filterPanelOpen
      ? "Hide range filter"
      : "Show range filter"
  }
  if (unifiedSheetState.filterPanelOpen) {
    renderNumericFilterPanel(root)
  }
  refreshUnifiedSheetTable(root)
}

function applyCurrentHourTimeFilter() {
  const { startMs, endMs } = getLocalHourRangeMs()
  unifiedSheetState.numericFilters = unifiedSheetState.numericFilters.filter(
    (f) => f && f.column !== "time"
  )
  unifiedSheetState.numericFilters.push({
    id: unifiedSheetState.nextFilterId++,
    column: "time",
    min: String(startMs),
    max: String(endMs),
  })
  unifiedSheetState.filterPanelOpen = true
  const needRedraw = alertsViewMode !== "sheet"
  if (needRedraw) {
    setAlertsViewMode("sheet")
  }
  const stream = getElement("alerts-stream")
  const root = stream?.querySelector(".alert-sheet-dashboard")
  if (root) syncSheetFilterPanelFromState(root)
}

function refreshUnifiedSheetTable(dash) {
  const table = dash.querySelector(".alert-sheet-table.unified")
  const thead = table?.querySelector("thead")
  const tbody = table?.querySelector("tbody")
  const footer = dash.querySelector(".alert-sheet-unified-footer")
  if (!table || !thead || !tbody || !footer) return

  const { allRows, working, cols } = computeUnifiedSheetDisplay()
  thead.replaceChildren()
  const hr = document.createElement("tr")
  if (cols.length === 0) {
    const th = document.createElement("th")
    th.textContent = "—"
    hr.appendChild(th)
  } else {
    for (const col of cols) {
      const th = document.createElement("th")
      th.dataset.col = col
      th.className = "alert-sheet-th-sortable"
      const grip = document.createElement("span")
      grip.className = "alert-sheet-col-drag"
      grip.textContent = "⋮⋮"
      grip.draggable = true
      grip.title = "Drag to reorder column"
      grip.setAttribute("aria-hidden", "true")
      grip.addEventListener("dragstart", (e) => {
        e.stopPropagation()
        e.dataTransfer.setData("text/plain", col)
        e.dataTransfer.effectAllowed = "move"
        th.classList.add("alert-sheet-th-dragging")
      })
      const label = document.createElement("span")
      label.className = "alert-sheet-col-label"
      label.textContent = getSheetColumnHeaderLabel(col)
      label.title = "Click to sort"
      label.addEventListener("click", (e) => {
        e.stopPropagation()
        if (unifiedSheetState.sortCol === col) {
          unifiedSheetState.sortDir =
            unifiedSheetState.sortDir === "asc" ? "desc" : "asc"
        } else {
          unifiedSheetState.sortCol = col
          unifiedSheetState.sortDir = "asc"
        }
        refreshUnifiedSheetTable(dash)
      })
      th.appendChild(grip)
      th.appendChild(label)
      if (unifiedSheetState.sortCol === col) {
        const ind = document.createElement("span")
        ind.className = "alert-sheet-sort-ind"
        ind.textContent = unifiedSheetState.sortDir === "desc" ? " ▼" : " ▲"
        th.appendChild(ind)
      }
      th.addEventListener("dragover", (e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = "move"
        th.classList.add("alert-sheet-th-drop-target")
      })
      th.addEventListener("dragleave", (e) => {
        if (!th.contains(e.relatedTarget)) {
          th.classList.remove("alert-sheet-th-drop-target")
        }
      })
      th.addEventListener("drop", (e) => {
        e.preventDefault()
        th.classList.remove("alert-sheet-th-drop-target")
        const fromCol = e.dataTransfer.getData("text/plain")
        if (fromCol && fromCol !== col) {
          reorderSheetColumns(dash, fromCol, col)
        }
      })
      hr.appendChild(th)
    }
  }
  thead.appendChild(hr)

  tbody.replaceChildren()
  if (cols.length === 0) {
    const tr = document.createElement("tr")
    const td = document.createElement("td")
    td.className = "alert-sheet-empty-msg"
    td.textContent =
      allRows.length === 0
        ? "No alerts yet."
        : "No columns visible — open Column controls or click Show all."
    tr.appendChild(td)
    tbody.appendChild(tr)
  } else {
    for (const row of working) {
      const tr = document.createElement("tr")
      for (const col of cols) {
        const td = document.createElement("td")
        appendSheetTableCell(td, col, row[col])
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
  }

  footer.textContent = `Showing ${working.length} of ${allRows.length} rows`
}

function reorderSheetColumns(dash, fromCol, toCol) {
  const allRows = getAllUnifiedSheetRows()
  const order = [...getSheetColumnsOrdered(allRows)]
  const fi = order.indexOf(fromCol)
  const ti = order.indexOf(toCol)
  if (fi < 0 || ti < 0 || fromCol === toCol) return
  const [moved] = order.splice(fi, 1)
  order.splice(ti, 0, moved)
  unifiedSheetState.sheetColumnOrder = order
  saveSheetColumnOrder(order)
  refreshUnifiedSheetTable(dash)
  renderColumnControlPanel(dash)
}

function createUnifiedSheetDashboard() {
  const root = document.createElement("div")
  root.className = "alert-sheet-dashboard"

  const toolbar = document.createElement("div")
  toolbar.className = "alert-sheet-toolbar"

  const search = document.createElement("input")
  search.type = "search"
  search.className = "alert-sheet-search"
  search.placeholder = "Search all columns…"
  search.autocomplete = "off"
  search.value = unifiedSheetState.searchRaw
  search.addEventListener("input", () => {
    unifiedSheetState.searchRaw = search.value
    if (sheetSearchDebounceTimer) clearTimeout(sheetSearchDebounceTimer)
    sheetSearchDebounceTimer = setTimeout(() => {
      sheetSearchDebounceTimer = null
      refreshUnifiedSheetTable(root)
    }, 120)
  })

  const btnFilter = document.createElement("button")
  btnFilter.type = "button"
  btnFilter.id = "aaa-sheet-toggle-filter"
  btnFilter.className = "ghost alert-sheet-toggle"
  btnFilter.textContent = unifiedSheetState.filterPanelOpen
    ? "Hide range filter"
    : "Show range filter"

  const btnCol = document.createElement("button")
  btnCol.type = "button"
  btnCol.className = "ghost alert-sheet-toggle"
  btnCol.textContent = unifiedSheetState.colPanelOpen
    ? "Hide column controls"
    : "Show column controls"

  const btnColReset = document.createElement("button")
  btnColReset.type = "button"
  btnColReset.className = "ghost alert-sheet-toggle"
  btnColReset.title =
    "Restore default column order (item, buyout_prices, realmNames, time, …)"
  btnColReset.textContent = "Reset column order"
  btnColReset.addEventListener("click", () => {
    unifiedSheetState.sheetColumnOrder = null
    try {
      localStorage.removeItem(SHEET_COLUMN_ORDER_STORAGE_KEY)
    } catch {
      // ignore
    }
    refreshUnifiedSheetTable(root)
    renderColumnControlPanel(root)
  })

  const toolbarActions = document.createElement("div")
  toolbarActions.className = "alert-sheet-toolbar-actions"
  toolbarActions.appendChild(btnFilter)
  toolbarActions.appendChild(btnCol)
  toolbarActions.appendChild(btnColReset)
  toolbar.appendChild(toolbarActions)
  toolbar.appendChild(search)

  const filterPanel = document.createElement("div")
  filterPanel.className = "alert-sheet-panel alert-sheet-filter-panel"
  filterPanel.hidden = !unifiedSheetState.filterPanelOpen
  const filterTitle = document.createElement("div")
  filterTitle.className = "alert-sheet-panel-title"
  filterTitle.textContent = "Range filter"
  const filterActions = document.createElement("div")
  filterActions.className = "alert-sheet-panel-actions"
  const addF = document.createElement("button")
  addF.type = "button"
  addF.className = "primary"
  addF.textContent = "Add filter"
  addF.addEventListener("click", () => {
    unifiedSheetState.numericFilters.push({
      id: unifiedSheetState.nextFilterId++,
      column: "",
      min: "",
      max: "",
    })
    renderNumericFilterPanel(root)
    refreshUnifiedSheetTable(root)
  })
  const clearF = document.createElement("button")
  clearF.type = "button"
  clearF.className = "danger"
  clearF.textContent = "Clear all"
  clearF.addEventListener("click", () => {
    unifiedSheetState.numericFilters = []
    renderNumericFilterPanel(root)
    refreshUnifiedSheetTable(root)
  })
  filterActions.appendChild(addF)
  filterActions.appendChild(clearF)
  const filterList = document.createElement("div")
  filterList.className = "alert-sheet-filter-list"
  const filterHint = document.createElement("div")
  filterHint.className = "alert-sheet-filter-hint"
  const filterHintNumeric = document.createElement("p")
  filterHintNumeric.textContent =
    "For numeric columns, choose a column and optional min / max. Bounds use the numbers parsed from cells (prices, percentages, etc.); leave min or max empty for an open-ended range."
  const filterHintTime = document.createElement("p")
  filterHintTime.textContent =
    "Time filters use each alert’s embed timestamp. The sheet shows local time; copying a Time cell puts ISO-8601 on the clipboard. You can also paste ISO-8601 or Unix ms."
  filterHint.appendChild(filterHintNumeric)
  filterHint.appendChild(filterHintTime)
  filterPanel.appendChild(filterTitle)
  filterPanel.appendChild(filterHint)
  filterPanel.appendChild(filterActions)
  filterPanel.appendChild(filterList)

  const colPanel = document.createElement("div")
  colPanel.className = "alert-sheet-panel alert-sheet-col-panel"
  colPanel.hidden = !unifiedSheetState.colPanelOpen
  const colTitle = document.createElement("div")
  colTitle.className = "alert-sheet-panel-title"
  colTitle.textContent = "Column controls"
  const colNav = document.createElement("div")
  colNav.className = "alert-sheet-col-nav"
  const colChecks = document.createElement("div")
  colChecks.className = "alert-sheet-col-checkboxes"
  const colPageLabel = document.createElement("span")
  colPageLabel.className = "alert-sheet-col-page-label"
  const prevP = document.createElement("button")
  prevP.type = "button"
  prevP.className = "ghost"
  prevP.textContent = "Previous"
  const nextP = document.createElement("button")
  nextP.type = "button"
  nextP.className = "ghost"
  nextP.textContent = "Next"
  const showAll = document.createElement("button")
  showAll.type = "button"
  showAll.className = "success"
  showAll.textContent = "Show all"
  const hideAll = document.createElement("button")
  hideAll.type = "button"
  hideAll.className = "danger"
  hideAll.textContent = "Hide all"
  colNav.appendChild(prevP)
  colNav.appendChild(colPageLabel)
  colNav.appendChild(nextP)
  const colFoot = document.createElement("div")
  colFoot.className = "alert-sheet-col-foot"
  colFoot.appendChild(showAll)
  colFoot.appendChild(hideAll)
  colPanel.appendChild(colTitle)
  colPanel.appendChild(colChecks)
  colPanel.appendChild(colNav)
  colPanel.appendChild(colFoot)

  prevP.addEventListener("click", () => {
    if (unifiedSheetState.colPage > 0) {
      unifiedSheetState.colPage--
      renderColumnControlPanel(root)
    }
  })
  nextP.addEventListener("click", () => {
    const allRows = getAllUnifiedSheetRows()
    const allCols = getSheetColumnsOrdered(allRows)
    const totalPages = Math.max(
      1,
      Math.ceil(allCols.length / SHEET_COL_PAGE_SIZE)
    )
    if (unifiedSheetState.colPage < totalPages - 1) {
      unifiedSheetState.colPage++
      renderColumnControlPanel(root)
    }
  })
  showAll.addEventListener("click", () => {
    const allRows = getAllUnifiedSheetRows()
    const allCols = getSheetColumnsOrdered(allRows)
    for (const c of allCols) unifiedSheetState.columnVisible[c] = true
    renderColumnControlPanel(root)
    refreshUnifiedSheetTable(root)
  })
  hideAll.addEventListener("click", () => {
    const allRows = getAllUnifiedSheetRows()
    const allCols = getSheetColumnsOrdered(allRows)
    for (const c of allCols) unifiedSheetState.columnVisible[c] = false
    renderColumnControlPanel(root)
    refreshUnifiedSheetTable(root)
  })

  btnFilter.addEventListener("click", () => {
    unifiedSheetState.filterPanelOpen = !unifiedSheetState.filterPanelOpen
    filterPanel.hidden = !unifiedSheetState.filterPanelOpen
    btnFilter.textContent = unifiedSheetState.filterPanelOpen
      ? "Hide range filter"
      : "Show range filter"
    if (unifiedSheetState.filterPanelOpen) {
      renderNumericFilterPanel(root)
    }
  })
  btnCol.addEventListener("click", () => {
    unifiedSheetState.colPanelOpen = !unifiedSheetState.colPanelOpen
    colPanel.hidden = !unifiedSheetState.colPanelOpen
    btnCol.textContent = unifiedSheetState.colPanelOpen
      ? "Hide column controls"
      : "Show column controls"
    if (unifiedSheetState.colPanelOpen) {
      renderColumnControlPanel(root)
    }
  })

  const scroll = document.createElement("div")
  scroll.className = "alert-sheet-scroll unified"
  const table = document.createElement("table")
  table.className = "alert-sheet-table unified"
  table.addEventListener("copy", (e) => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) return
    let node = sel.anchorNode
    if (!node) return
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement
    const td =
      node && typeof node.closest === "function" ? node.closest("td") : null
    if (
      !td ||
      td.dataset.sheetTimeIso == null ||
      td.dataset.sheetTimeIso === ""
    )
      return
    e.preventDefault()
    e.clipboardData.setData("text/plain", td.dataset.sheetTimeIso)
  })
  const thead = document.createElement("thead")
  const tbody = document.createElement("tbody")
  table.appendChild(thead)
  table.appendChild(tbody)
  scroll.appendChild(table)

  table.addEventListener("dragend", () => {
    table.querySelectorAll("th").forEach((th) => {
      th.classList.remove(
        "alert-sheet-th-dragging",
        "alert-sheet-th-drop-target"
      )
    })
  })

  const footer = document.createElement("div")
  footer.className = "alert-sheet-unified-footer"

  root.appendChild(toolbar)
  root.appendChild(filterPanel)
  root.appendChild(colPanel)
  root.appendChild(scroll)
  root.appendChild(footer)

  renderNumericFilterPanel(root)
  renderColumnControlPanel(root)
  refreshUnifiedSheetTable(root)
  return root
}

function redrawAlertsStream() {
  const stream = getElement("alerts-stream")
  if (!stream) return
  stream.replaceChildren()
  if (alertsViewMode === "sheet") {
    stream.appendChild(createUnifiedSheetDashboard())
    return
  }
  const query = alertsStreamSearchRaw.trim().toLowerCase()
  const frag = document.createDocumentFragment()
  for (const { embed } of alertEmbedHistory) {
    if (!embedMatchesFindType(embed, alertsFindTypeFilter)) continue
    if (!embedMatchesAlertsSearch(embed, query)) continue
    frag.appendChild(buildAlertElement(embed, alertsViewMode))
  }
  stream.appendChild(frag)
}

function embedMatchesAlertsSearch(embed, normalizedQuery) {
  if (!normalizedQuery) return true
  if (!embed || typeof embed !== "object") return false

  const parts = []
  if (embed.title) parts.push(String(embed.title))
  if (embed.description) parts.push(String(embed.description))
  if (embed.timestamp) parts.push(String(embed.timestamp))

  const fields = Array.isArray(embed.fields) ? embed.fields : []
  for (const f of fields) {
    if (f && f.name) parts.push(String(f.name))
    if (f && f.value) parts.push(String(f.value))
  }

  return parts.join("\n").toLowerCase().includes(normalizedQuery)
}

function refreshAlertsSearchUi() {
  const input = getElement("alerts-stream-search-input")
  if (!input) return
  input.value = alertsStreamSearchRaw
  input.disabled = alertsViewMode === "sheet"
  input.placeholder = alertsViewMode === "sheet" ? "" : "Search alerts..."
}

function buildAlertElement(embed, mode) {
  const fields = Array.isArray(embed.fields) ? embed.fields : []
  if (mode === "discord") {
    return createDiscordFlatGroup(embed, fields)
  }
  if (mode === "details") {
    return createAlertTableGroup(embed, fields)
  }
  return createDiscordFlatGroup(embed, fields)
}

function refreshAlertsViewToggleButtons() {
  for (const m of ALERT_VIEW_MODES) {
    const btn = document.getElementById(`alerts-view-${m}`)
    if (!btn) continue
    const on = alertsViewMode === m
    btn.classList.toggle("alerts-view-btn-active", on)
    btn.setAttribute("aria-pressed", on ? "true" : "false")
  }
}

function setAlertsViewMode(mode) {
  if (!ALERT_VIEW_MODES.includes(mode)) return
  if (mode === alertsViewMode) return
  alertsViewMode = mode
  localStorage.setItem(ALERTS_VIEW_STORAGE_KEY, mode)
  redrawAlertsStream()
  refreshAlertsViewToggleButtons()
  refreshAlertsSearchUi()
}

function appendAlertEmbed(embed) {
  const stream = getElement("alerts-stream")
  if (!stream || !embed || typeof embed !== "object") return
  const nearBottom =
    stream.scrollHeight - stream.scrollTop - stream.clientHeight < 140

  alertEmbedHistory.push({ embed })
  captureVendoringResults(embed)

  const hasVendorProfit = (
    Array.isArray(embed.fields) ? embed.fields : []
  ).some((field) =>
    String(field?.value || "").includes("`total_profit_copper:")
  )
  if (hasVendorProfit && !unifiedSheetState.sortCol) {
    unifiedSheetState.sortCol = "total_profit_copper"
    unifiedSheetState.sortDir = "desc"
  }

  const cap = getMaxInAppAlerts()
  if (alertsViewMode === "sheet") {
    if (alertEmbedHistory.length > cap) {
      alertEmbedHistory.shift()
    }
    let dash = stream.querySelector(".alert-sheet-dashboard")
    if (!dash) {
      redrawAlertsStream()
      dash = stream.querySelector(".alert-sheet-dashboard")
    }
    if (dash) refreshUnifiedSheetTable(dash)
  } else {
    const normalizedQuery = alertsStreamSearchRaw.trim().toLowerCase()
    const matchesSearch =
      embedMatchesFindType(embed, alertsFindTypeFilter) &&
      embedMatchesAlertsSearch(embed, normalizedQuery)
    if (alertEmbedHistory.length > cap) {
      while (alertEmbedHistory.length > cap) {
        alertEmbedHistory.shift()
      }
      redrawAlertsStream()
    } else if (matchesSearch) {
      stream.appendChild(buildAlertElement(embed, alertsViewMode))
    }
  }
  if (nearBottom) {
    stream.scrollTop = stream.scrollHeight
  }
}

// Helper function for fetch with timeout
async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    })
    clearTimeout(timeoutId)
    return response
  } catch (error) {
    clearTimeout(timeoutId)
    if (error.name === "AbortError") {
      throw new Error(`Request timeout after ${timeoutMs}ms`)
    }
    throw error
  }
}

// Helper function for safe DOM element access
function getElement(id) {
  const element = document.getElementById(id)
  if (!element) {
    console.warn(`Element with id "${id}" not found`)
  }
  return element
}

const WOW_DISCORD_CONSENT =
  "I have gone to discord and asked the devs about this api and i know it only updates once per hour and will not spam the api like an idiot and there is no point in making more than one request per hour and i will not make request for one item at a time i know many apis support calling multiple items at once"

let appVersion = "unknown"

function saddlebagFetchHeaders(base = {}) {
  return { ...base, "User-Agent": `AzerothAuctionAssassin/${appVersion}` }
}

const state = {
  megaData: {},
  desiredItems: {},
  alertScenarios: [],
  ilvlList: [],
  petIlvlList: [],
  shoppingLists: { schema: 1, lists: [] },
  realmLists: {},
  realmUpdates: {},
  processRunning: false,
}

let alertAudioCtx = null
let alertAudioEl = null
let alertAudioSrc = ""
let lastAlertSoundAt = 0
let startupRealmCheckRequested = false

function isAlertSoundEnabled() {
  return Boolean(state.megaData?.ALERT_SOUND_ENABLED)
}

function getAlertSoundVolume() {
  const n = Number(state.megaData?.ALERT_SOUND_VOLUME)
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return DEFAULT_ALERT_SOUND_VOLUME
  }
  return Math.min(100, Math.max(1, n))
}

function getAlertSoundFile() {
  return String(state.megaData?.ALERT_SOUND_FILE || "").trim()
}

function toLocalFileAudioSrc(soundFile) {
  const raw = String(soundFile || "").trim()
  if (!raw) return ""
  if (/^file:\/\//i.test(raw)) return raw
  const normalized = raw.replace(/\\/g, "/")
  const encoded = encodeURI(normalized).replace(/#/g, "%23")
  if (/^[a-zA-Z]:\//.test(normalized)) {
    return `file:///${encoded}`
  }
  if (normalized.startsWith("/")) {
    return `file://${encoded}`
  }
  return `file:///${encoded}`
}

function playBuiltInAlertSound(volume) {
  try {
    if (!alertAudioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      if (!AudioCtx) return
      alertAudioCtx = new AudioCtx()
    }
    if (alertAudioCtx.state === "suspended") {
      alertAudioCtx.resume().catch(() => {})
    }
    const t0 = alertAudioCtx.currentTime
    const osc = alertAudioCtx.createOscillator()
    const gain = alertAudioCtx.createGain()
    osc.type = "triangle"
    osc.frequency.setValueAtTime(880, t0)
    osc.frequency.exponentialRampToValueAtTime(1320, t0 + 0.08)
    const vol = Math.max(
      0.01,
      Math.min(
        1,
        (Number(volume || 0) / 100) * BUILTIN_ALERT_SOUND_GAIN_MULTIPLIER
      )
    )
    gain.gain.setValueAtTime(0.0001, t0)
    gain.gain.exponentialRampToValueAtTime(0.08 * vol, t0 + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12)
    osc.connect(gain)
    gain.connect(alertAudioCtx.destination)
    osc.start(t0)
    osc.stop(t0 + 0.13)
  } catch {
    // ignore audio errors so alerts continue normally
  }
}

function playAlertSound() {
  if (!isAlertSoundEnabled()) return
  const now = Date.now()
  if (now - lastAlertSoundAt < 120) return
  lastAlertSoundAt = now
  const vol = getAlertSoundVolume()
  const soundFile = getAlertSoundFile()
  if (!soundFile) {
    playBuiltInAlertSound(vol)
    return
  }
  try {
    const src = toLocalFileAudioSrc(soundFile)
    if (!alertAudioEl || alertAudioSrc !== src) {
      alertAudioEl = new Audio(src)
      alertAudioSrc = src
    }
    alertAudioEl.volume = Math.max(0.01, Math.min(1, vol / 100))
    alertAudioEl.currentTime = 0
    const playPromise = alertAudioEl.play()
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        playBuiltInAlertSound(vol)
      })
    }
  } catch {
    playBuiltInAlertSound(vol)
  }
}

function getMaxInAppAlerts() {
  const raw = state.megaData?.MAX_IN_APP_ALERTS
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return DEFAULT_MAX_IN_APP_ALERTS
  }
  return Math.min(MAX_IN_APP_ALERTS_HARD_CAP, Math.max(1, n))
}

/** Drop oldest alerts when history exceeds settings cap; refresh Alerts UI. */
function trimAlertEmbedHistoryToLimit() {
  const max = getMaxInAppAlerts()
  let changed = false
  while (alertEmbedHistory.length > max) {
    alertEmbedHistory.shift()
    changed = true
  }
  if (!changed) return
  const stream = getElement("alerts-stream")
  if (!stream) return
  if (alertsViewMode === "sheet") {
    const dash = stream.querySelector(".alert-sheet-dashboard")
    if (dash) refreshUnifiedSheetTable(dash)
  } else {
    redrawAlertsStream()
  }
}

const megaForm = getElement("mega-form")
const itemList = getElement("item-list")
const ilvlTable = getElement("ilvl-table")
const petIlvlTable = getElement("pet-ilvl-table")
const logPanel = getElement("log-panel")
const clearLogScreenBtn = getElement("clear-log-screen-btn")
const processState = getElement("process-state")
const saveSettingsBtn = getElement("save-settings-btn")
const reloadBtn = getElement("reload-btn")
const debugScanBtn = getElement("debug-scan-btn")
const vendorScanBtn = getElement("vendor-scan-btn")
const startBtn = getElement("start-btn")
const stopBtn = getElement("stop-btn")
const backBtn = getElement("back-btn")
const forwardBtn = getElement("forward-btn")
const navButtons = Array.from(document.querySelectorAll(".nav-btn"))
const itemSearchInput = getElement("item-search-input")
const itemSearchBtn = getElement("item-search-btn")
const itemSearchResults = getElement("item-search-results")
const itemSearchStatus = getElement("item-search-status")
const itemFilterInput = getElement("item-filter-input")
const ilvlFilterInput = getElement("ilvl-filter-input")
const petIlvlFilterInput = getElement("pet-ilvl-filter-input")
const petIlvlSearchInput = getElement("pet-ilvl-search-input")
const realmList = getElement("realm-list")
const realmForm = getElement("realm-form")
const realmRegionSelect = getElement("realm-region-select")
const realmNameInput = getElement("realm-name-input")
const realmIdInput = getElement("realm-id-input")
const realmFilterInput = getElement("realm-filter-input")
const resetRealmBtn = getElement("reset-realm-btn")
const removeRealmBtn = getElement("remove-realm-btn")
const removeAllRealmsBtn = getElement("remove-all-realms-btn")
const reloadRealmBtn = getElement("reload-realm-btn")
const realmLookupStatus = getElement("realm-lookup-status")
const realmUpdatesBody = getElement("realm-updates-body")
const realmUpdatesEmpty = getElement("realm-updates-empty")
const realmUpdatesSummary = getElement("realm-updates-summary")
const refreshRealmUpdatesBtn = getElement("refresh-realm-updates-btn")
const openRealmManager = getElement("open-realm-manager")
const closeRealmManager = getElement("close-realm-manager")
const realmManagementDrawer = getElement("realm-management-drawer")
const realmDrawerBackdrop = getElement("realm-drawer-backdrop")
const vendoringResultsBody = getElement("vendoring-results-body")
const vendoringResultsEmpty = getElement("vendoring-results-empty")
const vendoringSummary = getElement("vendoring-summary")
const selectAllVendoringResults = getElement("select-all-vendoring-results")
const copyAuctionatorListBtn = getElement("copy-auctionator-list-btn")
const vendoringNameFilter = getElement("vendoring-name-filter")
const vendoringRealmFilter = getElement("vendoring-realm-filter")
const marketDealForm = getElement("market-deal-form")
const marketDealScanBtn = getElement("market-deal-scan-btn")
const marketItemListScanBtn = getElement("market-item-list-scan-btn")
const marketPetListScanBtn = getElement("market-pet-list-scan-btn")
const marketMinDiscount = getElement("market-min-discount")
const marketMinProfitGold = getElement("market-min-profit-gold")
const marketMinSaleRate = getElement("market-min-sale-rate")
const marketMaxBuyoutGold = getElement("market-max-buyout-gold")
const marketResultLimit = getElement("market-result-limit")
const marketScanStatus = getElement("market-scan-status")
const marketScanSummary = getElement("market-scan-summary")
const marketMethodNote = getElement("market-method-note")
const marketResultsHead = getElement("market-results-head")
const marketResultsBody = getElement("market-results-body")
const marketResultsEmpty = getElement("market-results-empty")
const marketWorkspaceTabs = Array.from(
  document.querySelectorAll(".market-workspace-tab")
)
const marketWorkspacePanels = Array.from(
  document.querySelectorAll("[data-market-panel-content]")
)
const marketBrowseForm = getElement("market-browse-form")
const marketBrowseQuery = getElement("market-browse-query")
const marketItemClass = getElement("market-item-class")
const marketItemSubclass = getElement("market-item-subclass")
const marketBrowseLimit = getElement("market-browse-limit")
const marketBrowseStatus = getElement("market-browse-status")
const marketBrowseResults = getElement("market-browse-results")
const marketBrowseEmpty = getElement("market-browse-empty")
const marketRefreshTypes = getElement("market-refresh-types")
const ahFilterForm = getElement("ah-filter-form")
const ahQuery = getElement("ah-query")
const ahRealm = getElement("ah-realm")
const ahClass = getElement("ah-class")
const ahSubclass = getElement("ah-subclass")
const ahMinQuantity = getElement("ah-min-quantity")
const ahMinBuyout = getElement("ah-min-buyout")
const ahMaxBuyout = getElement("ah-max-buyout")
const ahMinDiscount = getElement("ah-min-discount")
const ahMinProfit = getElement("ah-min-profit")
const ahMinSaleRate = getElement("ah-min-sale-rate")
const ahMinVendorProfit = getElement("ah-min-vendor-profit")
const ahMinIlvl = getElement("ah-min-ilvl")
const ahMaxIlvl = getElement("ah-max-ilvl")
const ahLimit = getElement("ah-limit")
const ahListCheckboxes = getElement("ah-list-checkboxes")
const ahOpenFilters = getElement("ah-open-filters")
const ahCloseFilters = getElement("ah-close-filters")
const ahFilterDrawer = getElement("ah-filter-drawer")
const ahFilterTitle = getElement("ah-filter-title")
const ahFilterSubtitle = getElement("ah-filter-subtitle")
const ahAdvancedLabel = getElement("ah-advanced-label")
const ahFilterCount = getElement("ah-filter-count")
const ahOpenLists = getElement("ah-open-lists")
const ahListCount = getElement("ah-list-count")
const ahListSelector = getElement("ah-list-selector")
const ahCloseListSelector = getElement("ah-close-list-selector")
const ahSelectAllLists = getElement("ah-select-all-lists")
const ahClearAllLists = getElement("ah-clear-all-lists")
const ahApplyLists = getElement("ah-apply-lists")
const ahManageLists = getElement("ah-manage-lists")
const ahManageRules = getElement("ah-manage-rules")
const ahCloseRules = getElement("ah-close-rules")
const ahRulesDrawer = getElement("ah-rules-drawer")
const ahDrawerBackdrop = getElement("ah-drawer-backdrop")
const ahReset = getElement("ah-reset")
const ahApply = getElement("ah-apply")
const ahRefresh = getElement("ah-refresh")
const ahResultTitle = getElement("ah-result-title")
const ahStatus = getElement("ah-status")
const ahActiveFilters = getElement("ah-active-filters")
const ahResultsHead = getElement("ah-results-head")
const ahResultsBody = getElement("ah-results-body")
const ahResultsEmpty = getElement("ah-results-empty")
const ahModeButtons = Array.from(document.querySelectorAll("[data-ah-mode]"))
const ahListManager = getElement("ah-list-manager")
const ahCloseLists = getElement("ah-close-lists")
const ahCreateListForm = getElement("ah-create-list-form")
const ahNewListName = getElement("ah-new-list-name")
const ahManagerListButtons = getElement("ah-manager-list-buttons")
const ahListEditorEmpty = getElement("ah-list-editor-empty")
const ahListEditor = getElement("ah-list-editor")
const ahEditListName = getElement("ah-edit-list-name")
const ahRenameList = getElement("ah-rename-list")
const ahDeleteList = getElement("ah-delete-list")
const ahAddRuleForm = getElement("ah-add-rule-form")
const ahRuleKind = getElement("ah-rule-kind")
const ahRuleTarget = getElement("ah-rule-target")
const ahRuleSuggestions = getElement("ah-rule-suggestions")
const ahRulePrice = getElement("ah-rule-price")
const ahRuleSearch = getElement("ah-rule-search")
const ahRuleSummary = getElement("ah-rule-summary")
const ahRules = getElement("ah-rules")
const ahListEditorTabs = Array.from(
  document.querySelectorAll("[data-ah-list-editor-tab]")
)
const ahListEditorPanels = Array.from(
  document.querySelectorAll("[data-ah-list-editor-panel]")
)
const ahImportGroupForm = getElement("ah-import-group-form")
const ahImportSource = getElement("ah-import-source")
const ahImportDestination = getElement("ah-import-destination")
const ahImportPrice = getElement("ah-import-price")
const ahImportText = getElement("ah-import-text")
const ahImportStatus = getElement("ah-import-status")
const marketDashboardForm = getElement("market-dashboard-form")
const marketDashboardItemId = getElement("market-dashboard-item-id")
const marketDashboardStatus = getElement("market-dashboard-status")
const marketDashboardContent = getElement("market-dashboard-content")
const marketDashboardTitle = getElement("market-dashboard-title")
const marketDashboardCategory = getElement("market-dashboard-category")
const marketDashboardWowhead = getElement("market-dashboard-wowhead")
const marketDashboardWindows = getElement("market-dashboard-windows")
const marketDashboardRealms = getElement("market-dashboard-realms")
const marketDashboardWeekdays = getElement("market-dashboard-weekdays")
const marketSalesInsights = getElement("market-sales-insights")
const alertScenarioForm = getElement("alert-scenario-form")
const alertScenarioId = getElement("alert-scenario-id")
const alertScenarioName = getElement("alert-scenario-name")
const alertScenarioType = getElement("alert-scenario-type")
const alertScenarioDiscount = getElement("alert-scenario-discount")
const alertScenarioProfit = getElement("alert-scenario-profit")
const alertScenarioSaleRate = getElement("alert-scenario-sale-rate")
const alertScenarioMaxBuyout = getElement("alert-scenario-max-buyout")
const alertScenarioVendorUnit = getElement("alert-scenario-vendor-unit")
const alertScenarioVendorRealm = getElement("alert-scenario-vendor-realm")
const alertScenarioOverrides = getElement("alert-scenario-overrides")
const alertScenarioEnabled = getElement("alert-scenario-enabled")
const alertScenarioCancel = getElement("alert-scenario-cancel")
const alertScenarioStatus = getElement("alert-scenario-status")
const alertScenarioList = getElement("alert-scenario-list")
const restoreBackupBtn = getElement("restore-backup-btn")
const restoreBackupItemsBtn = getElement("restore-backup-items-btn")
const restoreBackupIlvlBtn = getElement("restore-backup-ilvl-btn")
const restoreBackupPetsBtn = getElement("restore-backup-pets-btn")
const resetSettingsBtn = getElement("reset-settings-btn")
const resetItemsBtn = getElement("reset-items-btn")
const resetIlvlBtn = getElement("reset-ilvl-btn")
const resetPetsBtn = getElement("reset-pets-btn")
const petIlvlSearchBtn = getElement("pet-ilvl-search-btn")
const petIlvlSearchResults = getElement("pet-ilvl-search-results")
const petIlvlSearchStatus = getElement("pet-ilvl-search-status")
const ilvlSearchInput = getElement("ilvl-search-input")
const ilvlSearchBtn = getElement("ilvl-search-btn")
const ilvlSearchResults = getElement("ilvl-search-results")
const ilvlSearchStatus = getElement("ilvl-search-status")
const itemSearchSuggest = getElement("item-search-suggest")
const petIlvlSearchSuggest = getElement("pet-ilvl-search-suggest")
const ilvlSearchSuggest = getElement("ilvl-search-suggest")
const importConfigBtn = getElement("import-config-btn")
const exportConfigBtn = getElement("export-config-btn")
const importItemsBtn = getElement("import-items-btn")
const exportItemsBtn = getElement("export-items-btn")
const importIlvlBtn = getElement("import-ilvl-btn")
const exportIlvlBtn = getElement("export-ilvl-btn")
const importPetIlvlBtn = getElement("import-pet-ilvl-btn")
const exportPetIlvlBtn = getElement("export-pet-ilvl-btn")
const pasteConfigBtn = getElement("paste-config-btn")
const copyConfigBtn = getElement("copy-config-btn")
const pasteItemsBtn = getElement("paste-items-btn")
const copyItemsBtn = getElement("copy-items-btn")
const pastePBSItemsBtn = getElement("paste-pbs-items-btn")
const pasteTSMItemsBtn = getElement("paste-tsm-items-btn")
const copyPBSItemsBtn = getElement("copy-pbs-items-btn")
const pasteIlvlBtn = getElement("paste-ilvl-btn")
const copyIlvlBtn = getElement("copy-ilvl-btn")
const pastePBSIlvlBtn = getElement("paste-pbs-ilvl-btn")
const copyPBSIlvlBtn = getElement("copy-pbs-ilvl-btn")
const pastePetIlvlBtn = getElement("paste-pet-ilvl-btn")
const copyPetIlvlBtn = getElement("copy-pet-ilvl-btn")
const pastePBSPetIlvlBtn = getElement("paste-pbs-pet-ilvl-btn")
const copyPBSPetIlvlBtn = getElement("copy-pbs-pet-ilvl-btn")
const alertSoundVolumeSlider = getElement("alert-sound-volume-slider")
const alertSoundVolumeInput = getElement("alert-sound-volume-input")
const alertSoundFileInput = getElement("alert-sound-file-input")
const alertSoundBrowseBtn = getElement("alert-sound-browse-btn")
const alertSoundClearBtn = getElement("alert-sound-clear-btn")
let itemNameMap = {}
let petNameMap = {}

function normalizeAlertSoundVolumeInput(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_ALERT_SOUND_VOLUME
  return Math.min(100, Math.max(1, Math.trunc(n)))
}

function syncAlertSoundControlsFromData(data) {
  const v = normalizeAlertSoundVolumeInput(data?.ALERT_SOUND_VOLUME)
  if (alertSoundVolumeSlider) alertSoundVolumeSlider.value = String(v)
  if (alertSoundVolumeInput) alertSoundVolumeInput.value = String(v)
  if (alertSoundFileInput) {
    alertSoundFileInput.value = String(data?.ALERT_SOUND_FILE || "")
  }
}

let itemSearchCache = null
let itemSearchLoading = false
let marketScanData = null
let marketScanMode = "deals"
let marketSort = { key: "", direction: "desc" }
let marketFilters = {}
let marketBrowseData = null
let marketBrowseSort = { key: "itemName", direction: "asc" }
let ahData = null
let ahMode = "all"
let ahSort = { key: "buyout", direction: "asc" }
let ahRunning = false
let ahInitialized = false
let activeShoppingListId = ""
let activeShoppingListPanel = "items"
let continuousAlertCycleRunning = false
const continuousMarketFindingsSeen = new Set()
const continuousVendorFindingsSeen = new Set()
let petSearchCache = null
let petSearchLoading = false

let editingIlvlIndex = null
let editingPetIlvlIndex = null

/**
 * Clear ilvl form and reset to "add new" mode
 */
function clearIlvlForm() {
  editingIlvlIndex = null
  const form = document.getElementById("ilvl-form")
  if (form) {
    form.reset()
    form.ilvl.value = 150
    form.max_ilvl.value = 10000
    form.buyout.value = 100000
    form.required_min_lvl.value = 1
    form.required_max_lvl.value = 999
    const submitBtn = form.querySelector('button[type="submit"]')
    if (submitBtn) submitBtn.textContent = "Add rule"
    form.ilvl.focus()
  }
}

/**
 * Convert pet quality integer to human-readable label
 * @param {number} quality - Quality value (-1, 0, 1, 2, or 3)
 * @returns {string} Human-readable quality label
 */
function getQualityLabel(quality) {
  const qualityMap = {
    "-1": "All",
    0: "Poor",
    1: "Common",
    2: "Uncommon",
    3: "Rare",
  }
  return qualityMap[String(quality)] || "All"
}

/**
 * Clear pet ilvl form and reset to "add new" mode
 */
function clearPetIlvlForm() {
  editingPetIlvlIndex = null
  const form = document.getElementById("pet-ilvl-form")
  if (form) {
    form.reset()
    form.minLevel.value = 1
    form.minQuality.value = "-1" // Set dropdown to "All"
    renderExcludeBreeds("")
    const submitBtn = form.querySelector('button[type="submit"]')
    if (submitBtn) submitBtn.textContent = "Add pet rule"
    form.petID.focus()
  }
}

/**
 * Get item name with fallback to "Unknown item name" if not found
 * @param {string|number} id - Item ID
 * @returns {string} Item name or "Unknown item name"
 */
function getItemName(id) {
  const key = String(id)
  return itemNameMap[key] || "Unknown item name"
}

function ensureItemName(id, name) {
  const key = String(id)
  if (name) {
    itemNameMap[key] = name
    return
  }
  if (itemNameMap[key]) return
  if (itemSearchCache) {
    const match = itemSearchCache.find((row) => String(row.itemID) === key)
    if (match?.itemName) {
      itemNameMap[key] = match.itemName
      return
    }
  }
  fetchItemNames().then(() => {
    const match = itemSearchCache?.find((row) => String(row.itemID) === key)
    if (match?.itemName) itemNameMap[key] = match.itemName
    renderItemList()
  })
}

/**
 * Get pet name with fallback to "Unknown pet name" if not found
 * @param {string|number} id - Pet ID
 * @returns {string} Pet name or "Unknown pet name"
 */
function getPetName(id) {
  const key = String(id)
  return petNameMap[key] || "Unknown pet name"
}

function ensurePetName(id, name) {
  const key = String(id)
  if (name) {
    petNameMap[key] = name
    return
  }
  if (petNameMap[key]) return
  if (petSearchCache) {
    const match = petSearchCache.find((row) => String(row.itemID) === key)
    if (match?.itemName) {
      petNameMap[key] = match.itemName
      return
    }
  }
  fetchPetNames().then(() => {
    const match = petSearchCache?.find((row) => String(row.itemID) === key)
    if (match?.itemName) petNameMap[key] = match.itemName
    renderPetIlvlRules()
  })
}

function setRunning(running) {
  state.processRunning = running
  processState.textContent = running ? "AH Scan Running" : "Not Running"
  processState.style.background = running
    ? "rgba(74,210,149,0.18)"
    : "rgba(128,255,234,0.1)"
  startBtn.disabled = running
  if (debugScanBtn) debugScanBtn.disabled = running
  if (vendorScanBtn) vendorScanBtn.disabled = running
  stopBtn.disabled = !running
}

function showView(view) {
  if (view !== "market") closeAhDrawers()
  if (view !== "realms") closeRealmManagement()
  document
    .querySelectorAll(".view")
    .forEach((node) =>
      node.classList.toggle("active", node.dataset.view === view)
    )
  navButtons.forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.viewTarget === view)
  )
  if (view === "alerts") {
    redrawAlertsStream()
    refreshAlertsViewToggleButtons()
  }
  if (view === "realms") {
    renderRealmList()
    renderRealmUpdates()
  }
  if (view === "vendoring") renderVendoringResults()
  if (view === "market") {
    if (!ahData && !ahRunning) runAuctionHouseQuery()
  }
  // Initialize exclude breeds dropdown when pet-ilvl view is shown
  if (view === "pet-ilvl") {
    // Use setTimeout to ensure DOM is ready
    setTimeout(() => {
      const list = document.getElementById("exclude-breeds-list")
      const display = document.getElementById("exclude-breeds-display")
      if (list && display) {
        // Always re-render to ensure checkboxes are created
        const currentValue =
          display.textContent === "Select breed IDs..."
            ? ""
            : display.textContent
        renderExcludeBreeds(currentValue)
      }
    }, 50)
  }
}

function setupSettingsTabs() {
  if (!megaForm || megaForm.dataset.tabsReady === "true") return
  megaForm.dataset.tabsReady = "true"
  const definitions = {
    account: {
      title: "Account & Data",
      description: "Blizzard access, region, faction, and local storage.",
    },
    scans: {
      title: "Scan Rules",
      description: "What AAA looks for and the minimum values worth showing.",
    },
    notifications: {
      title: "Notifications",
      description:
        "Where alerts are delivered and how they get your attention.",
    },
    advanced: {
      title: "Advanced",
      description:
        "Timing, performance, compatibility, and diagnostic behavior.",
    },
  }
  const panels = {}
  for (const [key, definition] of Object.entries(definitions)) {
    const panel = document.createElement("section")
    panel.className = "settings-panel form-grid"
    panel.dataset.settingsPanel = key
    panel.hidden = key !== "account"
    const heading = document.createElement("div")
    heading.className = "settings-panel-heading"
    const title = document.createElement("h3")
    title.textContent = definition.title
    const description = document.createElement("p")
    description.className = "muted"
    description.textContent = definition.description
    heading.appendChild(title)
    heading.appendChild(description)
    panel.appendChild(heading)
    panels[key] = panel
  }

  const accountNames = new Set([
    "WOW_CLIENT_ID",
    "WOW_CLIENT_SECRET",
    "WOW_REGION",
    "FACTION",
  ])
  const scanNames = new Set([
    "DISCOUNT_PERCENT",
    "TOKEN_PRICE",
    "MIN_VENDOR_PROFIT_GOLD",
    "MIN_VENDOR_TOTAL_PROFIT_GOLD",
    "RUN_SCAN_ON_OPEN",
    "AUTO_REFRESH_MARKET_DATA",
    "MARKET_SCAN_ALERTS_ENABLED",
    "VENDOR_SNIPES_ENABLED",
    "SHOW_BID_PRICES",
  ])
  const notificationNames = new Set([
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "MAX_IN_APP_ALERTS",
    "MAX_TELEGRAM_MESSAGES_PER_30_SECONDS",
    "TELEGRAM_ALERTS_ENABLED",
    "IN_APP_ALERTS_ENABLED",
    "ALERT_SOUND_ENABLED",
  ])

  const destinationFor = (element) => {
    if (
      element.querySelector?.("#data-dir-input") ||
      element.querySelector?.('[name="WOW_CLIENT_ID"]') ||
      element.querySelector?.('[name="WOW_CLIENT_SECRET"]')
    ) {
      return "account"
    }
    if (element.classList?.contains("alert-sound-panel")) {
      return "notifications"
    }
    const field = element.querySelector?.("[name]")
    const name = field?.name || ""
    if (accountNames.has(name)) return "account"
    if (scanNames.has(name)) return "scans"
    if (notificationNames.has(name)) return "notifications"
    return "advanced"
  }

  const originalChildren = Array.from(megaForm.children)
  for (const element of originalChildren) {
    if (element.classList?.contains("toggles")) {
      for (const toggle of Array.from(element.children)) {
        toggle.classList.add("settings-toggle")
        panels[destinationFor(toggle)].appendChild(toggle)
      }
      element.remove()
    } else {
      panels[destinationFor(element)].appendChild(element)
    }
  }
  Object.values(panels).forEach((panel) => megaForm.appendChild(panel))

  const tabs = Array.from(document.querySelectorAll("[data-settings-tab]"))
  const activate = (key) => {
    tabs.forEach((tab) => {
      const active = tab.dataset.settingsTab === key
      tab.classList.toggle("active", active)
      tab.setAttribute("aria-selected", active ? "true" : "false")
    })
    Object.values(panels).forEach((panel) => {
      panel.hidden = panel.dataset.settingsPanel !== key
    })
  }
  tabs.forEach((tab) =>
    tab.addEventListener("click", () => activate(tab.dataset.settingsTab))
  )
}

function parseNums(text) {
  if (!text) return []
  const values = []
  const invalid = []
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .forEach((t) => {
      const n = Number(t)
      if (Number.isNaN(n)) {
        invalid.push(t)
      } else {
        values.push(n)
      }
    })
  if (invalid.length > 0) {
    throw new Error(
      `Invalid number tokens: ${invalid.join(
        ", "
      )}. All values must be numbers.`
    )
  }
  return values
}

function parseModifierFilterInput(text) {
  const trimmed = String(text || "").trim()
  if (!trimmed) return { modifierValues: [], modifierObjects: [] }

  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
    throw new Error(
      'Modifiers must be valid JSON. Example: [{"type":28,"value":3608}]'
    )
  }

  try {
    const parsed = JSON.parse(trimmed)
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.modifiers)
      ? parsed.modifiers
      : []
    const normalized = list
      .map((m) => ({
        type: Number(m?.type),
        value: Number(m?.value),
      }))
      .filter((m) => Number.isFinite(m.type) && Number.isFinite(m.value))
    if (normalized.length === 0) {
      throw new Error("No valid {type,value} modifiers found in JSON.")
    }
    return { modifierValues: [], modifierObjects: normalized }
  } catch (err) {
    throw new Error(
      err?.message ||
        "Invalid modifier JSON. Expected an array of objects with type/value."
    )
  }
}

function updateSuggestions(inputEl, suggestEl, cache) {
  const term = (inputEl.value || "").toLowerCase().trim()
  if (!cache || !cache.length) return
  const matches = cache
    .filter((row) => row.itemName && row.itemName.toLowerCase().includes(term))
    .slice(0, 12)
  suggestEl.innerHTML = matches
    .map((row) => `<option value="${escapeHtml(row.itemName)}"></option>`)
    .join("")
}

async function handleImport(target, btn) {
  const res = await window.aaa.importJson(target)
  if (res?.error) {
    appendLog(`Import error: ${res.error}\n`)
    return
  }
  await loadState()
  flashButton(btn, "Imported!")
}

async function handleExport(target, btn) {
  const res = await window.aaa.exportJson(target)
  if (res?.error) {
    appendLog(`Export error: ${res.error}\n`)
  } else {
    flashButton(btn, "Exported!")
  }
}

function flashButton(btn, label = "Done") {
  if (!btn) return
  const original = btn.textContent
  btn.textContent = label
  btn.disabled = true
  setTimeout(() => {
    btn.textContent = original
    btn.disabled = false
  }, 900)
}

/**
 * Show a toast notification message
 * @param {string} message - The message to display
 * @param {string} type - 'error' or 'success' (default: 'error')
 * @param {number} duration - Duration in milliseconds (default: 3000)
 */
function showToast(message, type = "error", duration = 3000) {
  // Remove any existing toast
  const existing = document.querySelector(".toast")
  if (existing) existing.remove()

  const toast = document.createElement("div")
  toast.className = `toast ${type === "success" ? "success" : ""}`
  toast.textContent = message
  document.body.appendChild(toast)

  setTimeout(() => {
    toast.style.animation = "toastSlideIn 0.3s ease-out reverse"
    setTimeout(() => toast.remove(), 300)
  }, duration)
}

function showPasteModal(title, placeholder, onSubmit) {
  const overlay = document.createElement("div")
  overlay.className = "modal-overlay"
  const modal = document.createElement("div")
  modal.className = "modal"
  const heading = document.createElement("div")
  heading.style.fontWeight = "700"
  heading.textContent = title
  const ta = document.createElement("textarea")
  ta.placeholder = placeholder
  const actions = document.createElement("div")
  actions.className = "modal-actions"
  const cancel = document.createElement("button")
  cancel.className = "ghost"
  cancel.textContent = "Cancel"
  const apply = document.createElement("button")
  apply.className = "primary"
  apply.textContent = "Import"
  actions.appendChild(cancel)
  actions.appendChild(apply)
  modal.appendChild(heading)
  modal.appendChild(ta)
  modal.appendChild(actions)
  overlay.appendChild(modal)
  document.body.appendChild(overlay)
  ta.focus()

  const cleanup = () => overlay.remove()
  cancel.onclick = cleanup
  overlay.onclick = (e) => {
    if (e.target === overlay) cleanup()
  }
  apply.onclick = async () => {
    const text = ta.value
    if (!text.trim()) return cleanup()
    // Close modal first, then run onSubmit (which may show toast)
    cleanup()
    await onSubmit(text)
  }
}

function showBackupModal(title, backups, onSelect) {
  const overlay = document.createElement("div")
  overlay.className = "modal-overlay"
  const modal = document.createElement("div")
  modal.className = "modal"
  modal.style.maxWidth = "500px"
  const heading = document.createElement("div")
  heading.style.fontWeight = "700"
  heading.style.marginBottom = "16px"
  heading.textContent = title
  const list = document.createElement("div")
  list.style.display = "flex"
  list.style.flexDirection = "column"
  list.style.gap = "8px"
  list.style.maxHeight = "400px"
  list.style.overflowY = "auto"
  list.style.marginBottom = "16px"

  if (backups.length === 0) {
    const emptyMsg = document.createElement("div")
    emptyMsg.className = "muted"
    emptyMsg.textContent = "No backups found"
    list.appendChild(emptyMsg)
  } else {
    backups.forEach((backup) => {
      const item = document.createElement("button")
      item.className = "ghost"
      item.style.textAlign = "left"
      item.style.padding = "12px"
      item.style.cursor = "pointer"
      item.textContent = backup.displayDate
      item.onclick = () => {
        cleanup()
        onSelect(backup)
      }
      list.appendChild(item)
    })
  }

  const actions = document.createElement("div")
  actions.className = "modal-actions"
  const cancel = document.createElement("button")
  cancel.className = "ghost"
  cancel.textContent = "Cancel"
  actions.appendChild(cancel)
  modal.appendChild(heading)
  modal.appendChild(list)
  modal.appendChild(actions)
  overlay.appendChild(modal)
  document.body.appendChild(overlay)

  const cleanup = () => overlay.remove()
  cancel.onclick = cleanup
  overlay.onclick = (e) => {
    if (e.target === overlay) cleanup()
  }
}

function validatePetIlvlFormat(data) {
  // Check if it's the legacy format (object with numeric keys) and convert it
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const keys = Object.keys(data)
    if (keys.length > 0 && keys.every((k) => !Number.isNaN(Number(k)))) {
      // Convert legacy format to new format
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

      return { valid: true, converted }
    }
  }

  // Must be an array
  if (!Array.isArray(data)) {
    return {
      valid: false,
      error:
        'Invalid format. Expected an array of pet rules: [{"petID": 183, "price": 100000, ...}]',
    }
  }

  // Validate and filter rules, collecting invalid ones
  const validRules = []
  const invalidRules = []

  for (let i = 0; i < data.length; i++) {
    const rule = data[i]
    if (!rule || typeof rule !== "object") {
      invalidRules.push({ index: i, reason: "must be an object" })
      continue
    }

    // Check required fields
    if (rule.petID === undefined || rule.petID === null) {
      invalidRules.push({ index: i, reason: 'missing required field "petID"' })
      continue
    }

    if (rule.price === undefined || rule.price === null) {
      invalidRules.push({ index: i, reason: 'missing required field "price"' })
      continue
    }

    // Validate types and ranges
    const petID = Number(rule.petID)
    const price = Number(rule.price)
    const minLevel = Number(rule.minLevel ?? 1)
    const minQuality = Number(rule.minQuality ?? -1)
    const excludeBreeds = Array.isArray(rule.excludeBreeds)
      ? rule.excludeBreeds.map((b) => Number(b)).filter((b) => !Number.isNaN(b))
      : []

    // Validate pet ID range (1-10000)
    if (Number.isNaN(petID) || petID < 1 || petID > 10000) {
      invalidRules.push({
        index: i,
        reason: `petID must be between 1 and 10000, got ${rule.petID}`,
      })
      continue
    }

    // Validate price
    if (Number.isNaN(price) || price <= 0) {
      invalidRules.push({
        index: i,
        reason: `price must be greater than 0, got ${rule.price}`,
      })
      continue
    }

    // Validate minLevel (1-25)
    if (Number.isNaN(minLevel) || minLevel < 1 || minLevel > 25) {
      invalidRules.push({
        index: i,
        reason: `minLevel must be between 1 and 25, got ${
          rule.minLevel ?? "undefined"
        }`,
      })
      continue
    }

    // Validate minQuality (-1 to 3)
    if (Number.isNaN(minQuality) || minQuality < -1 || minQuality > 3) {
      invalidRules.push({
        index: i,
        reason: `minQuality must be between -1 and 3, got ${
          rule.minQuality ?? "undefined"
        }`,
      })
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
      valid: false,
      error: "No valid pet rules found. All rules were invalid.",
    }
  }

  // Return valid rules and info about invalid ones
  return {
    valid: true,
    validRules,
    invalidCount: invalidRules.length,
    invalidRules: invalidRules.slice(0, 5), // Show first 5 invalid rules for feedback
  }
}

async function handlePasteAAA(target, btn) {
  showPasteModal("Import AAA JSON", "{...}", async (raw) => {
    try {
      let parsed = JSON.parse(raw)

      // Validate pet ilvl format before importing
      if (target === "petIlvlList") {
        const validation = validatePetIlvlFormat(parsed)
        if (!validation.valid) {
          appendLog(`Import error: ${validation.error}\n`)
          showToast(validation.error, "error", 5000)
          return
        }
        // Legacy object format
        if (validation.converted) {
          parsed = validation.converted
          appendLog(
            `Converted legacy format: ${validation.converted.length} pet rules imported\n`
          )
          // New array format
        } else if (validation.validRules) {
          parsed = validation.validRules
          if (validation.invalidCount) {
            appendLog(
              `Skipped ${validation.invalidCount} invalid pet rules during import\n`
            )
          }
        }
      }

      if (target === "megaData") {
        state.megaData = await window.aaa.saveMegaData(parsed)
      } else if (target === "desiredItems") {
        state.desiredItems = await window.aaa.saveItems(parsed)
      } else if (target === "ilvlList") {
        state.ilvlList = await window.aaa.saveIlvl(parsed)
      } else if (target === "petIlvlList") {
        state.petIlvlList = await window.aaa.savePetIlvl(parsed)
      }
      await loadState()
      flashButton(btn, "Imported!")
    } catch (err) {
      const errorMsg =
        err instanceof SyntaxError
          ? `Invalid JSON: ${err.message}`
          : `Paste error: ${err.message || err}`
      appendLog(`${errorMsg}\n`)
      showToast(errorMsg, "error", 5000)
    }
  })
}

async function handleCopyAAA(target, btn) {
  let data
  if (target === "megaData") data = state.megaData
  else if (target === "desiredItems") data = state.desiredItems
  else if (target === "ilvlList") data = state.ilvlList
  else if (target === "petIlvlList") data = state.petIlvlList
  if (data === undefined) return
  await navigator.clipboard.writeText(JSON.stringify(data, null, 2))
  appendLog("Copied JSON to clipboard\n")
  flashButton(btn, "Copied!")
}

function discountPercent() {
  const val = Number(
    state.megaData?.DISCOUNT_PERCENT || state.megaData?.discount_percent || 10
  )
  if (!Number.isFinite(val)) return 10
  return val
}

async function handlePastePBSItems(btn) {
  showPasteModal(
    "Import PBS items",
    'Example: Snipe?"Item";;0;0;0;0;0;0;0;50000;;#;;',
    async (text) => {
      await fetchItemNames()
      const pbs_data = text.replace(/\r|\n/g, "").split("^")
      const pbs_prices = {}
      for (const entry of pbs_data) {
        const parts = entry.split(";;")
        if (!parts[0]) continue
        let item_name = parts[0].trim()
        if (item_name.startsWith('"') && item_name.endsWith('"')) {
          item_name = item_name.slice(1, -1)
        }
        const price_parts = (parts[1] || "").split(";")
        const last = price_parts[price_parts.length - 1]
        const price = last && !Number.isNaN(Number(last)) ? Number(last) : null
        pbs_prices[item_name.toLowerCase()] = price
      }
      const tempItems = { ...state.desiredItems }
      for (const row of itemSearchCache || []) {
        const lower = row.itemName.toLowerCase()
        if (Object.hasOwn(pbs_prices, lower)) {
          const price = pbs_prices[lower]
          if (price !== null) {
            tempItems[String(row.itemID)] = price
          } else {
            const pct = discountPercent() / 100
            tempItems[String(row.itemID)] = Math.round(
              Number(row.desiredPrice || 0) * pct
            )
          }
        }
      }
      state.desiredItems = await window.aaa.saveItems(tempItems)
      await loadState()
      flashButton(btn, "Imported!")
    }
  )
}

async function handleCopyPBSItems(btn) {
  await fetchItemNames()
  const entries = []
  for (const [id, price] of Object.entries(state.desiredItems)) {
    const name = getItemName(id)
    entries.push(`"${name}";;0;0;0;0;0;0;0;${Math.trunc(Number(price))};;#;;`)
  }
  const timestamp = Date.now()
  const out = `AAA PBS List ${timestamp}^${entries.join("^")}`
  await navigator.clipboard.writeText(out)
  appendLog("Copied PBS items string to clipboard\n")
  flashButton(btn, "Copied!")
}

async function handlePasteTSMItems(btn) {
  showPasteModal(
    "Import TSM group",
    "Paste a TradeSkillMaster group export string here",
    async (text) => {
      try {
        const importedItems = await window.aaa.importTsmItems(text)
        const importedCount = Object.keys(importedItems).length
        state.desiredItems = await window.aaa.saveItems({
          ...state.desiredItems,
          ...importedItems,
        })
        await loadState()
        appendLog(
          `Imported ${importedCount} TSM item IDs with max prices set to 0\n`
        )
        flashButton(btn, `Imported ${importedCount}!`)
      } catch (error) {
        const message = `TSM import error: ${error.message || error}`
        appendLog(`${message}\n`)
        showToast(message, "error", 5000)
      }
    }
  )
}

async function handlePastePBSIlvl(btn) {
  showPasteModal(
    "Import PBS ilvl string",
    'Example: Snipe?"Item";;430;470;1;80;0;0;0;50000;;#;;',
    async (text) => {
      await fetchItemNames()
      const pbs_data = text.replace(/\r|\n/g, "").split("^")
      const rules = [...state.ilvlList]
      for (const entry of pbs_data) {
        const parts = entry.split(";;")
        if (parts.length < 2) continue
        let item_name = parts[0].trim()
        if (item_name.startsWith('"') && item_name.endsWith('"')) {
          item_name = item_name.slice(1, -1)
        }
        const values = parts[1].split(";")
        if (values.length < 8) continue
        if (
          values[0] === "0" &&
          values[1] === "0" &&
          values[2] === "0" &&
          values[3] === "0"
        ) {
          continue
        }
        const min_ilvl = Number(values[0]) || 1
        const max_ilvl = Number(values[1]) || 10000
        const min_level = Number(values[2]) || 1
        const max_level = Number(values[3]) || 999
        const price = Number(values[7]) || 0
        const match = (itemSearchCache || []).find(
          (row) =>
            row.itemName &&
            row.itemName.toLowerCase() === item_name.toLowerCase()
        )
        const item_ids = match ? [Number(match.itemID)] : []
        const rule = {
          ilvl: min_ilvl,
          max_ilvl: max_ilvl,
          buyout: price,
          sockets: false,
          speed: false,
          leech: false,
          avoidance: false,
          crit: false,
          haste: false,
          mastery: false,
          versatility: false,
          item_ids,
          required_min_lvl: min_level,
          required_max_lvl: max_level,
          bonus_lists: [],
          modifier_values: [],
          modifier_objects: [],
          item_names: {},
          base_ilvls: {},
          base_required_levels: {},
        }
        rules.push(rule)
      }
      state.ilvlList = await window.aaa.saveIlvl(rules)
      await loadState()
      flashButton(btn, "Imported!")
    }
  )
}

async function handleCopyPBSIlvl(btn) {
  await fetchItemNames()
  const entries = []
  for (const rule of state.ilvlList) {
    const ids = rule.item_ids && rule.item_ids.length ? rule.item_ids : [0]
    for (const id of ids) {
      const name = getItemName(id)
      entries.push(
        `"${name}";;${rule.ilvl};${rule.max_ilvl};${
          rule.required_min_lvl || 0
        };${rule.required_max_lvl || 0};0;0;0;${Math.trunc(
          Number(rule.buyout) || 0
        )};;#;;`
      )
    }
  }
  const timestamp = Date.now()
  const out = `AAA PBS Ilvl List ${timestamp}^${entries.join("^")}`
  await navigator.clipboard.writeText(out)
  appendLog("Copied PBS ilvl string to clipboard\n")
  flashButton(btn, "Copied!")
}

async function handlePastePBSPetIlvl(btn) {
  showPasteModal(
    "Import PBS pets",
    'Example: Snipe?"Pet";;0;0;0;0;0;0;0;50000;;#;;',
    async (text) => {
      await fetchPetNames()
      const pbs_data = text.replace(/\r|\n/g, "").split("^")
      const rules = [...state.petIlvlList]
      for (const pet of pbs_data) {
        const parts = pet.split(";;")
        if (!parts[0]) continue
        let pet_name = parts[0].trim()
        if (pet_name.startsWith('"') && pet_name.endsWith('"')) {
          pet_name = pet_name.slice(1, -1)
        }
        const price_parts = (parts[1] || "").split(";")
        const last = price_parts[price_parts.length - 1]
        const price = last && !Number.isNaN(Number(last)) ? Number(last) : null
        const match = (petSearchCache || []).find(
          (row) =>
            row.itemName &&
            row.itemName.toLowerCase() === pet_name.toLowerCase()
        )
        if (!match) continue
        rules.push({
          petID: Number(match.itemID),
          price: price !== null ? price : Number(match.desiredPrice || 0),
          minLevel: 1,
          minQuality: -1,
          excludeBreeds: [],
        })
      }
      state.petIlvlList = await window.aaa.savePetIlvl(rules)
      await loadState()
      flashButton(btn, "Imported!")
    }
  )
}

async function handleCopyPBSPetIlvl(btn) {
  await fetchPetNames()
  const entries = []
  for (const rule of state.petIlvlList) {
    const name = getPetName(rule.petID)
    entries.push(
      `"${name}";;0;0;0;0;0;0;0;${Math.trunc(Number(rule.price) || 0)};;#;;`
    )
  }
  const timestamp = Date.now()
  const out = `AAA PBS Pet Ilvl List ${timestamp}^${entries.join("^")}`
  await navigator.clipboard.writeText(out)
  appendLog("Copied PBS pet string to clipboard\n")
  flashButton(btn, "Copied!")
}

function splitCopper(totalCopper) {
  const total = Math.max(0, Math.trunc(Number(totalCopper) || 0))
  return {
    gold: Math.floor(total / 10000),
    silver: Math.floor((total % 10000) / 100),
    copper: total % 100,
  }
}

function renderMoneyInputs(prefix, totalCopper) {
  const parts = splitCopper(totalCopper)
  const gold = megaForm.elements[`${prefix}_GOLD`]
  const silver = megaForm.elements[`${prefix}_SILVER`]
  const copper = megaForm.elements[`${prefix}_COPPER_PART`]
  if (gold) gold.value = String(parts.gold)
  if (silver) silver.value = String(parts.silver)
  if (copper) copper.value = String(parts.copper)
}

function readMoneyInputs(prefix) {
  const gold = Number(megaForm.elements[`${prefix}_GOLD`]?.value || 0)
  const silver = Number(megaForm.elements[`${prefix}_SILVER`]?.value || 0)
  const copper = Number(megaForm.elements[`${prefix}_COPPER_PART`]?.value || 0)
  return gold * 10000 + silver * 100 + copper
}

function renderMarketAlertInputs(data) {
  if (marketMinDiscount) {
    marketMinDiscount.value = String(
      data.MARKET_SCAN_MIN_DISCOUNT_PERCENT ?? 20
    )
  }
  if (marketMinProfitGold) {
    marketMinProfitGold.value = String(
      Math.max(0, Number(data.MARKET_SCAN_MIN_PROFIT_COPPER ?? 1000000)) / 10000
    )
  }
  if (marketMinSaleRate) {
    marketMinSaleRate.value = String(
      data.MARKET_SCAN_MIN_SALE_RATE_PERCENT ?? 1
    )
  }
  if (marketMaxBuyoutGold) {
    marketMaxBuyoutGold.value = String(
      Math.max(0, Number(data.MARKET_SCAN_MAX_BUYOUT_COPPER ?? 0)) / 10000
    )
  }
  if (marketResultLimit) {
    marketResultLimit.value = String(data.MARKET_SCAN_RESULT_LIMIT ?? 200)
  }
}

function readMarketAlertInputs(out) {
  out.MARKET_SCAN_MIN_DISCOUNT_PERCENT = Math.max(
    0,
    Number(marketMinDiscount?.value || 0)
  )
  out.MARKET_SCAN_MIN_PROFIT_COPPER = Math.round(
    Math.max(0, Number(marketMinProfitGold?.value || 0)) * 10000
  )
  out.MARKET_SCAN_MIN_SALE_RATE_PERCENT = Math.max(
    0,
    Number(marketMinSaleRate?.value || 0)
  )
  out.MARKET_SCAN_MAX_BUYOUT_COPPER = Math.round(
    Math.max(0, Number(marketMaxBuyoutGold?.value || 0)) * 10000
  )
  out.MARKET_SCAN_RESULT_LIMIT = Math.max(
    1,
    Math.trunc(Number(marketResultLimit?.value || 200))
  )
}

function renderMegaForm(data) {
  // Iterate over all form elements, not just FormData entries
  // This ensures all checkboxes are set, even if they're unchecked
  for (const el of megaForm.elements) {
    if (!el.name) continue
    if (el.type === "checkbox") {
      if (el.name === "USE_POST_MIDNIGHT_ILVL") {
        el.checked = Boolean(data[el.name] ?? true)
      } else if (el.name === "TELEGRAM_ALERTS_ENABLED") {
        el.checked = Boolean(data[el.name] ?? true)
      } else if (el.name === "IN_APP_ALERTS_ENABLED") {
        el.checked = Boolean(data[el.name] ?? false)
      } else {
        el.checked = Boolean(data[el.name])
      }
    } else if (el.type !== "submit" && el.type !== "button") {
      if (el.name === "MAX_IN_APP_ALERTS") {
        const v = data[el.name]
        el.value = String(
          v === undefined || v === null || v === ""
            ? DEFAULT_MAX_IN_APP_ALERTS
            : v
        )
      } else if (el.name === "MAX_TELEGRAM_MESSAGES_PER_30_SECONDS") {
        const v = data[el.name]
        el.value = String(
          v === undefined || v === null || v === ""
            ? DEFAULT_MAX_TELEGRAM_MESSAGES_PER_30_SECONDS
            : v
        )
      } else if (el.name === "ALERT_SOUND_VOLUME") {
        el.value = String(normalizeAlertSoundVolumeInput(data[el.name]))
      } else {
        el.value = data[el.name] ?? ""
      }
    }
  }
  renderMoneyInputs("MIN_VENDOR_PROFIT", data.MIN_VENDOR_PROFIT_COPPER)
  renderMoneyInputs(
    "MIN_VENDOR_TOTAL_PROFIT",
    data.MIN_VENDOR_TOTAL_PROFIT_COPPER
  )
  renderMarketAlertInputs(data)
  // Handle extra alerts checkboxes separately
  renderExtraAlerts(data.EXTRA_ALERTS || "")
  syncAlertSoundControlsFromData(data)
}

function readMegaForm() {
  const out = {}
  // Iterate over all form elements, not just FormData entries
  // This ensures all checkboxes are saved, even if they're unchecked
  for (const el of megaForm.elements) {
    if (!el.name) continue
    if (el.type === "checkbox") {
      out[el.name] = el.checked
    } else if (el.type === "number") {
      const num = Number(el.value)
      out[el.name] = Number.isNaN(num) ? "" : num
    } else if (el.type !== "submit" && el.type !== "button") {
      out[el.name] = el.value
    }
  }
  // Handle extra alerts checkboxes separately
  out.EXTRA_ALERTS = readExtraAlerts()
  out.MIN_VENDOR_PROFIT_COPPER = readMoneyInputs("MIN_VENDOR_PROFIT")
  out.MIN_VENDOR_TOTAL_PROFIT_COPPER = readMoneyInputs(
    "MIN_VENDOR_TOTAL_PROFIT"
  )
  readMarketAlertInputs(out)
  for (const suffix of ["GOLD", "SILVER", "COPPER_PART"]) {
    delete out[`MIN_VENDOR_PROFIT_${suffix}`]
    delete out[`MIN_VENDOR_TOTAL_PROFIT_${suffix}`]
  }
  return out
}

/**
 * Render extra alerts checkboxes (1-59) in dropdown
 */
function renderExtraAlerts(extraAlertsJson) {
  const list = document.getElementById("extra-alerts-list")
  const display = document.getElementById("extra-alerts-display")
  if (!list || !display) return

  // Parse the JSON array, default to empty array if invalid
  let selectedMinutes = []
  if (extraAlertsJson) {
    try {
      selectedMinutes = JSON.parse(extraAlertsJson)
      if (!Array.isArray(selectedMinutes)) {
        selectedMinutes = []
      }
    } catch {
      selectedMinutes = []
    }
  }

  // Update display text
  if (selectedMinutes.length === 0) {
    display.textContent = "Select minutes..."
  } else {
    const sorted = [...selectedMinutes].sort((a, b) => a - b)
    if (sorted.length <= 5) {
      display.textContent = sorted.join(", ")
    } else {
      display.textContent = `${sorted.length} minutes selected`
    }
  }

  // Clear list
  list.innerHTML = ""

  // Create checkboxes for minutes 1-59
  for (let i = 1; i <= 59; i++) {
    const label = document.createElement("label")
    label.className = "extra-alert-checkbox"

    const checkbox = document.createElement("input")
    checkbox.type = "checkbox"
    checkbox.value = i
    checkbox.name = `extra_alert_${i}`
    checkbox.checked = selectedMinutes.includes(i)
    checkbox.addEventListener("change", () => {
      updateExtraAlertsDisplay()
    })

    const span = document.createElement("span")
    span.textContent = i

    label.appendChild(checkbox)
    label.appendChild(span)
    list.appendChild(label)
  }
}

/**
 * Update the display text for extra alerts dropdown
 */
function updateExtraAlertsDisplay() {
  const display = document.getElementById("extra-alerts-display")
  if (!display) return

  const selectedMinutes = readExtraAlertsArray()
  if (selectedMinutes.length === 0) {
    display.textContent = "Select minutes..."
  } else {
    const sorted = [...selectedMinutes].sort((a, b) => a - b)
    if (sorted.length <= 5) {
      display.textContent = sorted.join(", ")
    } else {
      display.textContent = `${sorted.length} minutes selected`
    }
  }
}

/**
 * Read extra alerts checkboxes and return as array of numbers
 */
function readExtraAlertsArray() {
  const list = document.getElementById("extra-alerts-list")
  if (!list) return []

  const selectedMinutes = []
  const checkboxes = list.querySelectorAll('input[type="checkbox"]:checked')
  for (const checkbox of checkboxes) {
    const value = Number(checkbox.value)
    if (!isNaN(value) && value >= 1 && value <= 59) {
      selectedMinutes.push(value)
    }
  }

  return selectedMinutes
}

/**
 * Read extra alerts checkboxes and return as JSON array string
 */
function readExtraAlerts() {
  const selectedMinutes = readExtraAlertsArray()
  // Sort the array for consistency
  selectedMinutes.sort((a, b) => a - b)
  return JSON.stringify(selectedMinutes)
}

/**
 * Render a key-value list with optional label function
 * @param {HTMLElement} target - Target element to render into
 * @param {Object} data - Key-value data object
 * @param {Function} onRemove - Callback for remove button
 * @param {Function} labelFn - Optional function that receives raw (id, price) and returns HTML string. Must escape HTML internally.
 * @param {Function} onClick - Optional click handler
 */
/**
 * Render a key-value list with optional label function
 * @param {HTMLElement} target - Target element to render into
 * @param {Object} data - Key-value data object
 * @param {Function} onRemove - Callback for remove button
 * @param {(labelEl: HTMLElement, id: string, price: string) => void} labelFn
 *   Optional function that receives the label container and raw (id, price)
 *   and is responsible for safely populating the DOM (using textContent, etc.).
 * @param {Function} onClick - Optional click handler
 */
function renderKVList(target, data, onRemove, labelFn, onClick) {
  target.innerHTML = ""
  const entries = Object.entries(data)
  if (entries.length === 0) {
    const li = document.createElement("li")
    li.textContent = "No entries yet."
    li.style.color = "#90a4b8"
    target.appendChild(li)
    return
  }
  entries.forEach(([id, price]) => {
    const li = document.createElement("li")
    const labelDiv = document.createElement("div")
    if (labelFn) {
      // labelFn populates labelDiv using safe DOM APIs
      labelFn(labelDiv, String(id), String(price))
    } else {
      // Default: use safe DOM APIs
      const strong = document.createElement("strong")
      strong.textContent = String(id)
      labelDiv.appendChild(strong)
      labelDiv.appendChild(document.createTextNode(` → ${price}`))
    }
    if (onClick) {
      labelDiv.style.cursor = "pointer"
      labelDiv.onclick = (e) => {
        e.stopPropagation()
        onClick(id, price)
      }
    }
    li.appendChild(labelDiv)
    const btn = document.createElement("button")
    btn.textContent = "Remove"
    btn.className = "ghost"
    btn.onclick = (e) => {
      e.stopPropagation()
      onRemove(id)
    }
    li.appendChild(btn)
    target.appendChild(li)
  })
}

function renderItemList() {
  const filterTerm = itemFilterInput
    ? itemFilterInput.value.toLowerCase().trim()
    : ""
  let filteredData = { ...state.desiredItems }

  if (filterTerm) {
    filteredData = {}
    Object.entries(state.desiredItems).forEach(([id, price]) => {
      const name = getItemName(id)
      const searchText = `${id} ${name}`.toLowerCase()
      if (searchText.includes(filterTerm)) {
        filteredData[id] = price
      }
    })
  }

  const itemForm = document.getElementById("item-form")
  const handleItemClick = (itemId, price) => {
    if (itemForm) {
      itemForm.id.value = itemId
      itemForm.price.value = price
      itemForm.id.focus()
    }
  }

  renderKVList(
    itemList,
    filteredData,
    removeItem,
    (labelEl, itemId, p) => {
      const name = getItemName(itemId) || "Unknown item name"
      const idNum = Number.parseInt(itemId, 10)

      const strong = document.createElement("strong")
      const link = document.createElement("a")

      // Guard against unexpected non-numeric IDs
      const safeId = Number.isFinite(idNum) ? String(idNum) : String(itemId)

      link.href = `https://www.wowhead.com/item=${safeId}`
      link.target = "_blank"
      link.rel = "noopener noreferrer"
      link.setAttribute("data-wowhead", `item=${safeId}`)
      link.textContent = safeId

      strong.appendChild(link)
      strong.appendChild(document.createTextNode(` • ${name}`))

      labelEl.appendChild(strong)
      labelEl.appendChild(document.createTextNode(` → ${String(p)}`))
    },
    handleItemClick
  )
}

function renderIlvlRules() {
  ilvlTable.innerHTML = ""
  if (!state.ilvlList.length) {
    const div = document.createElement("div")
    div.className = "table-row"
    div.textContent = "No ilvl rules yet."
    div.style.color = "#90a4b8"
    ilvlTable.appendChild(div)
    return
  }

  const filterTerm = ilvlFilterInput
    ? ilvlFilterInput.value.toLowerCase().trim()
    : ""
  let filteredRules = state.ilvlList

  if (filterTerm) {
    filteredRules = state.ilvlList.filter((rule) => {
      const itemIds = (rule.item_ids || []).map(String)
      const itemNames = itemIds.map((id) => getItemName(id))
      const requiredStats = []
      if (rule.sockets) requiredStats.push("sockets")
      if (rule.speed) requiredStats.push("speed")
      if (rule.leech) requiredStats.push("leech")
      if (rule.avoidance) requiredStats.push("avoidance")
      if (rule.crit) requiredStats.push("crit")
      if (rule.haste) requiredStats.push("haste")
      if (rule.mastery) requiredStats.push("mastery")
      if (rule.versatility) requiredStats.push("versatility", "vers")
      const searchText = `${itemIds.join(" ")} ${itemNames.join(" ")} ${
        rule.bonus_lists?.join(" ") || ""
      } ${rule.modifier_values?.join(" ") || ""} ${
        rule.modifier_objects?.map((m) => `${m.type}:${m.value}`).join(" ") ||
        ""
      } ${requiredStats.join(" ")}`.toLowerCase()
      return searchText.includes(filterTerm)
    })
  }

  if (!filteredRules.length) {
    const div = document.createElement("div")
    div.className = "table-row"
    div.textContent = filterTerm
      ? "No rules match your filter."
      : "No ilvl rules yet."
    div.style.color = "#90a4b8"
    ilvlTable.appendChild(div)
    return
  }

  filteredRules.forEach((rule, filteredIdx) => {
    const idx = state.ilvlList.indexOf(rule)
    const row = document.createElement("div")
    row.className = "table-row"
    row.style.cursor = "pointer"

    const pill = document.createElement("div")
    pill.className = "pill"
    pill.textContent = `#${filteredIdx + 1}`
    row.appendChild(pill)

    const ilvlDiv = document.createElement("div")
    ilvlDiv.textContent = `ilvl ${rule.ilvl}-${rule.max_ilvl}`
    row.appendChild(ilvlDiv)

    const buyoutDiv = document.createElement("div")
    buyoutDiv.textContent = `${rule.buyout} gold`
    row.appendChild(buyoutDiv)

    const detailsDiv = document.createElement("div")
    if (rule.item_ids?.length) {
      const itemsLabel = document.createTextNode("Items: ")
      detailsDiv.appendChild(itemsLabel)
      const itemIds = rule.item_ids.slice(0, 5)
      itemIds.forEach((id, i) => {
        if (i > 0) {
          detailsDiv.appendChild(document.createTextNode(", "))
        }
        const nm = getItemName(id)
        const itemNameSpan = document.createElement("span")
        itemNameSpan.textContent = nm
        detailsDiv.appendChild(itemNameSpan)
        detailsDiv.appendChild(document.createTextNode(" ("))
        const itemLink = document.createElement("a")
        itemLink.href = `https://www.wowhead.com/item=${id}`
        itemLink.target = "_blank"
        itemLink.rel = "noopener noreferrer"
        itemLink.setAttribute("data-wowhead", `item=${id}`)
        itemLink.textContent = String(id)
        detailsDiv.appendChild(itemLink)
        detailsDiv.appendChild(document.createTextNode(")"))
      })
      if (rule.item_ids.length > 5) {
        detailsDiv.appendChild(document.createTextNode("…"))
      }
    } else {
      detailsDiv.textContent = "Any items"
    }

    const bonusesDiv1 = document.createElement("div")
    bonusesDiv1.className = "bonuses"
    bonusesDiv1.textContent = `Bonus IDs: ${
      rule.bonus_lists?.map(String).map(escapeHtml).join(", ") || "Any"
    }`
    detailsDiv.appendChild(bonusesDiv1)

    const modifiersDiv = document.createElement("div")
    modifiersDiv.className = "bonuses"
    const modifierObjectsLabel = Array.isArray(rule.modifier_objects)
      ? rule.modifier_objects
          .map((m) => `${m.type}:${m.value}`)
          .map(escapeHtml)
          .join(", ")
      : ""
    const modifierValuesLabel = Array.isArray(rule.modifier_values)
      ? rule.modifier_values.map(String).map(escapeHtml).join(", ")
      : ""
    modifiersDiv.textContent = `Modifiers: ${
      modifierObjectsLabel || modifierValuesLabel || "Any"
    }`
    detailsDiv.appendChild(modifiersDiv)

    const bonusesDiv2 = document.createElement("div")
    bonusesDiv2.className = "bonuses"
    bonusesDiv2.textContent = `Player lvl: ${rule.required_min_lvl}-${rule.required_max_lvl}`
    detailsDiv.appendChild(bonusesDiv2)

    const bonusesDiv3 = document.createElement("div")
    bonusesDiv3.className = "bonuses"
    bonusesDiv3.textContent = `Sockets:${rule.sockets ? "Y" : "N"} Speed:${
      rule.speed ? "Y" : "N"
    } Leech:${rule.leech ? "Y" : "N"} Avoid:${rule.avoidance ? "Y" : "N"}`
    detailsDiv.appendChild(bonusesDiv3)

    const bonusesDiv4 = document.createElement("div")
    bonusesDiv4.className = "bonuses"
    bonusesDiv4.textContent = `Crit:${rule.crit ? "Y" : "N"} Haste:${
      rule.haste ? "Y" : "N"
    } Mastery:${rule.mastery ? "Y" : "N"} Vers:${rule.versatility ? "Y" : "N"}`
    detailsDiv.appendChild(bonusesDiv4)

    row.appendChild(detailsDiv)
    const button = document.createElement("button")
    button.textContent = "Remove"
    button.className = "ghost"
    button.onclick = (e) => {
      e.stopPropagation()
      removeIlvlRule(idx)
    }
    row.appendChild(button)

    // Make row clickable to populate form
    row.onclick = (e) => {
      if (e.target === button || e.target.closest("button")) return
      const form = document.getElementById("ilvl-form")
      if (form) {
        editingIlvlIndex = idx
        form.ilvl.value = rule.ilvl || 150
        form.max_ilvl.value = rule.max_ilvl || 10000
        form.buyout.value = rule.buyout || 100000
        form.item_ids.value = (rule.item_ids || []).join(", ")
        form.bonus_lists.value = (rule.bonus_lists || []).join(", ")
        if (
          Array.isArray(rule.modifier_objects) &&
          rule.modifier_objects.length
        ) {
          form.modifier_values.value = JSON.stringify(rule.modifier_objects)
        } else {
          form.modifier_values.value = (rule.modifier_values || []).join(", ")
        }
        form.required_min_lvl.value = rule.required_min_lvl || 1
        form.required_max_lvl.value = rule.required_max_lvl || 1000
        form.sockets.checked = rule.sockets || false
        form.speed.checked = rule.speed || false
        form.leech.checked = rule.leech || false
        form.avoidance.checked = rule.avoidance || false
        form.crit.checked = rule.crit || false
        form.haste.checked = rule.haste || false
        form.mastery.checked = rule.mastery || false
        form.versatility.checked = rule.versatility || false
        const submitBtn = form.querySelector('button[type="submit"]')
        if (submitBtn) submitBtn.textContent = "Update rule"
        form.ilvl.focus()
      }
    }

    ilvlTable.appendChild(row)
  })
}

function renderPetIlvlRules() {
  petIlvlTable.innerHTML = ""
  if (!state.petIlvlList.length) {
    const div = document.createElement("div")
    div.className = "table-row"
    div.textContent = "No pet rules yet."
    div.style.color = "#90a4b8"
    petIlvlTable.appendChild(div)
    return
  }

  const filterTerm = petIlvlFilterInput
    ? petIlvlFilterInput.value.toLowerCase().trim()
    : ""
  let filteredRules = state.petIlvlList

  if (filterTerm) {
    filteredRules = state.petIlvlList.filter((rule) => {
      const name = getPetName(rule.petID)
      const searchText = `${rule.petID} ${name}`.toLowerCase()
      return searchText.includes(filterTerm)
    })
  }

  if (!filteredRules.length) {
    const div = document.createElement("div")
    div.className = "table-row"
    div.textContent = filterTerm
      ? "No rules match your filter."
      : "No pet rules yet."
    div.style.color = "#90a4b8"
    petIlvlTable.appendChild(div)
    return
  }

  filteredRules.forEach((rule, filteredIdx) => {
    const idx = state.petIlvlList.indexOf(rule)
    const name = getPetName(rule.petID)
    const row = document.createElement("div")
    row.className = "table-row"
    row.style.cursor = "pointer"

    const pill = document.createElement("div")
    pill.className = "pill"
    pill.textContent = `#${filteredIdx + 1}`
    row.appendChild(pill)

    const petIdDiv = document.createElement("div")
    petIdDiv.textContent = `Pet ${rule.petID}`
    row.appendChild(petIdDiv)

    const priceDiv = document.createElement("div")
    priceDiv.textContent = `${rule.price} gold`
    row.appendChild(priceDiv)

    const detailsDiv = document.createElement("div")
    const nameSpan = document.createElement("span")
    nameSpan.textContent = name
    detailsDiv.appendChild(nameSpan)

    const bonusesDiv = document.createElement("div")
    bonusesDiv.className = "bonuses"
    bonusesDiv.textContent = `Min lvl ${
      rule.minLevel
    }, quality ${getQualityLabel(rule.minQuality)}, exclude breeds: ${
      rule.excludeBreeds?.map(String).map(escapeHtml).join(",") || "none"
    }`
    detailsDiv.appendChild(bonusesDiv)

    row.appendChild(detailsDiv)
    const button = document.createElement("button")
    button.textContent = "Remove"
    button.className = "ghost"
    button.onclick = (e) => {
      e.stopPropagation()
      removePetIlvlRule(idx)
    }
    row.appendChild(button)

    // Make row clickable to populate form
    row.onclick = (e) => {
      if (e.target === button || e.target.closest("button")) return
      const form = document.getElementById("pet-ilvl-form")
      if (form) {
        editingPetIlvlIndex = idx
        form.petID.value = rule.petID || ""
        form.price.value = rule.price || ""
        form.minLevel.value = rule.minLevel || 1
        form.minQuality.value =
          rule.minQuality !== undefined ? String(rule.minQuality) : "-1"
        renderExcludeBreeds((rule.excludeBreeds || []).join(", "))
        const submitBtn = form.querySelector('button[type="submit"]')
        if (submitBtn) submitBtn.textContent = "Update pet rule"
        form.petID.focus()
      }
    }

    petIlvlTable.appendChild(row)
  })
}

function formatLocalLogMessage(message) {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, "0")
  const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate()
  )} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  const lines = String(message ?? "")
    .replace(/\r/g, "")
    .split("\n")
  const formatted = lines
    .filter((entry) => entry.length > 0)
    .map((entry) => `[${timestamp}] ${entry}`)
    .join("\n")
  return formatted ? `${formatted}\n` : ""
}

function appendLog(line, { alreadyTimestamped = false, persist = true } = {}) {
  const formatted = alreadyTimestamped
    ? String(line)
    : formatLocalLogMessage(line)
  if (!formatted) return
  logPanel.textContent += formatted
  logPanel.scrollTop = logPanel.scrollHeight
  if (persist && window.aaa?.writeLog) {
    window.aaa.writeLog(formatted).catch(() => {
      // Silently fail if log file isn't available
    })
  }
}

async function loadState() {
  const payload = await window.aaa.loadState()
  state.megaData = payload.megaData || {}
  state.desiredItems = payload.desiredItems || {}
  state.alertScenarios = Array.isArray(payload.alertScenarios)
    ? payload.alertScenarios
    : []
  state.ilvlList = payload.ilvlList || []
  state.petIlvlList = payload.petIlvlList || []
  state.shoppingLists = payload.shoppingLists || { schema: 1, lists: [] }
  state.realmUpdates = payload.realmUpdates || {}
  setRunning(Boolean(payload.processRunning))
  renderMegaForm(state.megaData)
  renderItemList()
  renderIlvlRules()
  renderPetIlvlRules()
  renderRealmUpdates()
  renderAlertScenarios()
  await loadRealmLists()
  initializeAuctionHouse()
  await loadDataDir()
  await loadZoomLevel()

  // Initialize extra alerts grid if not already rendered
  const container = document.getElementById("extra-alerts-container")
  if (container && container.children.length === 0) {
    renderExtraAlerts(state.megaData.EXTRA_ALERTS || "")
  }

  // attempt to hydrate name maps so existing lists show names once fetched
  fetchItemNames().then(() => {
    renderItemList()
    renderIlvlRules()
  })
  fetchPetNames().then(() => {
    renderPetIlvlRules()
  })

  trimAlertEmbedHistoryToLimit()

  const runScanOnOpen = Boolean(state.megaData?.RUN_SCAN_ON_OPEN ?? true)
  const shouldRunStartupScan =
    runScanOnOpen && !startupRealmCheckRequested && !state.processRunning
  if (!startupRealmCheckRequested) {
    startupRealmCheckRequested = true
  }
  if (shouldRunStartupScan) {
    const clientId = String(state.megaData?.WOW_CLIENT_ID || "").trim()
    const clientSecret = String(state.megaData?.WOW_CLIENT_SECRET || "").trim()
    const region = state.megaData?.WOW_REGION || "EU"
    const hasRealms = Object.keys(state.realmLists[region] || {}).length > 0
    if (clientId && clientSecret && hasRealms) {
      const result = await window.aaa.runStartupRealmCheck()
      if (result?.started) {
        setRunning(true)
        appendLog("Automatic startup realm dump check started\n")
      } else if (result?.error) {
        appendLog(`Startup realm check failed: ${result.error}\n`)
      }
    }
  }
}

async function loadDataDir() {
  const dataDirInput = document.getElementById("data-dir-input")
  if (dataDirInput) {
    const currentDir = await window.aaa.getDataDir()
    dataDirInput.value = currentDir
  }
}

function updateZoomDisplay(zoomFactor) {
  const zoomDisplay = document.getElementById("zoom-level-display")
  if (zoomDisplay) {
    const zoomPercent = Math.round((zoomFactor || 1.0) * 100)
    zoomDisplay.textContent = `${zoomPercent}%`
  }
}

async function loadZoomLevel() {
  try {
    const result = await window.aaa.getZoomLevel()
    updateZoomDisplay(result.zoom || 1.0)
  } catch (err) {
    console.error("Failed to load zoom level:", err)
    const zoomDisplay = document.getElementById("zoom-level-display")
    if (zoomDisplay) {
      zoomDisplay.textContent = "Unknown"
    }
  }
}

async function fetchItemNames() {
  if (itemSearchLoading) return itemSearchCache
  if (itemSearchCache) return itemSearchCache

  itemSearchLoading = true
  itemSearchStatus.textContent = "Loading item names…"
  const region = state.megaData?.WOW_REGION || "EU"
  try {
    const resp = await fetchWithTimeout(
      "https://api.saddlebagexchange.com/api/wow/megaitemnames",
      {
        method: "POST",
        headers: saddlebagFetchHeaders({
          "Content-Type": "application/json",
          Accept: "application/json",
        }),
        body: JSON.stringify({
          discord_consent: WOW_DISCORD_CONSENT,
          region,
          discount: 1,
        }),
      },
      30000
    )
    const data = await resp.json()
    itemSearchCache = Array.isArray(data) ? data : []
    itemNameMap = {}
    itemSearchCache.forEach((row) => {
      if (row?.itemID && row?.itemName) {
        itemNameMap[String(row.itemID)] = row.itemName
      }
    })
    itemSearchStatus.textContent = `Loaded ${itemSearchCache.length} entries for ${region}`
    updateSuggestions(itemSearchInput, itemSearchSuggest, itemSearchCache)
    updateSuggestions(ilvlSearchInput, ilvlSearchSuggest, itemSearchCache)
  } catch (err) {
    console.error("Item search fetch failed", err)
    itemSearchStatus.textContent = "Failed to load items (check connection)"
    itemSearchCache = []
  } finally {
    itemSearchLoading = false
  }
  return itemSearchCache
}

function renderItemSearchResults(results) {
  itemSearchResults.innerHTML = ""
  if (!results.length) {
    const div = document.createElement("div")
    div.className = "muted tiny"
    div.textContent = "No matches."
    itemSearchResults.appendChild(div)
    return
  }
  results.forEach((row) => {
    const div = document.createElement("div")
    div.className = "search-result"

    // Apply discount percentage to the average price
    const pct = discountPercent() / 100
    const recommendedPrice = Math.round(Number(row.desiredPrice || 0) * pct)

    const innerDiv = document.createElement("div")
    const nameDiv = document.createElement("div")
    const strong = document.createElement("strong")
    strong.textContent = row.itemName
    nameDiv.appendChild(strong)
    innerDiv.appendChild(nameDiv)

    const metaDiv = document.createElement("div")
    metaDiv.className = "meta"
    metaDiv.textContent = `ID: ${row.itemID} • Recommended: ${recommendedPrice}`
    innerDiv.appendChild(metaDiv)

    div.appendChild(innerDiv)
    const btn = document.createElement("button")
    btn.textContent = "Use"
    btn.className = "primary"
    btn.onclick = () => {
      const form = document.getElementById("item-form")
      form.id.value = row.itemID
      form.price.value = recommendedPrice
      ensureItemName(String(row.itemID), row.itemName)
      showView("items")
    }
    div.appendChild(btn)
    itemSearchResults.appendChild(div)
  })
}

async function handleItemSearch() {
  const term = (itemSearchInput.value || "").toLowerCase().trim()
  if (!term) {
    itemSearchStatus.textContent = "Enter a search term."
    return
  }
  const items = await fetchItemNames()
  if (!items.length) return
  updateSuggestions(itemSearchInput, itemSearchSuggest, items)
  const matches = items
    .filter((x) => x.itemName && x.itemName.toLowerCase().includes(term))
    .slice(0, 30)
  itemSearchStatus.textContent = `Showing ${matches.length} results for "${term}"`
  renderItemSearchResults(matches)
}

function renderIlvlSearchResults(results) {
  ilvlSearchResults.innerHTML = ""
  if (!results.length) {
    const div = document.createElement("div")
    div.className = "muted tiny"
    div.textContent = "No matches."
    ilvlSearchResults.appendChild(div)
    return
  }
  results.forEach((row) => {
    const div = document.createElement("div")
    div.className = "search-result"

    // Apply discount percentage to the average price
    const pct = discountPercent() / 100
    const recommendedPrice = Math.round(Number(row.desiredPrice || 0) * pct)

    const innerDiv = document.createElement("div")
    const nameDiv = document.createElement("div")
    const strong = document.createElement("strong")
    strong.textContent = row.itemName
    nameDiv.appendChild(strong)
    innerDiv.appendChild(nameDiv)

    const metaDiv = document.createElement("div")
    metaDiv.className = "meta"
    metaDiv.textContent = `ID: ${row.itemID} • Recommended: ${recommendedPrice}`
    innerDiv.appendChild(metaDiv)

    div.appendChild(innerDiv)
    const btn = document.createElement("button")
    btn.textContent = "Use"
    btn.className = "primary"
    btn.onclick = () => {
      const form = document.getElementById("ilvl-form")
      let current = []
      try {
        current = parseNums(form.item_ids.value)
      } catch (err) {
        // If form has invalid data, show error and clear it, then add the new item
        showToast(
          "Form contains invalid item IDs. Clearing and adding new item.",
          "error"
        )
        form.item_ids.value = ""
      }
      if (!current.includes(Number(row.itemID))) {
        current.push(Number(row.itemID))
      }
      form.item_ids.value = current.join(", ")
      if (!form.buyout.value || Number(form.buyout.value) === 0) {
        form.buyout.value = recommendedPrice
      }
      ensureItemName(String(row.itemID), row.itemName)
      showView("ilvl")
    }
    div.appendChild(btn)
    ilvlSearchResults.appendChild(div)
  })
}

async function handleIlvlSearch() {
  const term = (ilvlSearchInput.value || "").toLowerCase().trim()
  if (!term) {
    ilvlSearchStatus.textContent = "Enter a search term."
    return
  }
  const items = await fetchItemNames()
  if (!items.length) return
  updateSuggestions(ilvlSearchInput, ilvlSearchSuggest, items)
  const matches = items
    .filter((x) => x.itemName && x.itemName.toLowerCase().includes(term))
    .slice(0, 30)
  ilvlSearchStatus.textContent = `Showing ${matches.length} results for "${term}"`
  renderIlvlSearchResults(matches)
}

async function fetchPetNames() {
  if (petSearchLoading) return petSearchCache
  if (petSearchCache) return petSearchCache

  petSearchLoading = true
  petIlvlSearchStatus.textContent = "Loading pets…"
  const region = state.megaData?.WOW_REGION || "EU"
  try {
    const resp = await fetchWithTimeout(
      "https://api.saddlebagexchange.com/api/wow/megaitemnames",
      {
        method: "POST",
        headers: saddlebagFetchHeaders({
          "Content-Type": "application/json",
          Accept: "application/json",
        }),
        body: JSON.stringify({
          discord_consent: WOW_DISCORD_CONSENT,
          region,
          discount: 1,
          pets: true,
        }),
      },
      30000
    )
    const data = await resp.json()
    petSearchCache = Array.isArray(data) ? data : []
    petNameMap = {}
    petSearchCache.forEach((row) => {
      if (row?.itemID && row?.itemName) {
        petNameMap[String(row.itemID)] = row.itemName
      }
    })
    petIlvlSearchStatus.textContent = `Loaded ${petSearchCache.length} pet entries for ${region}`
  } catch (err) {
    console.error("Pet search fetch failed", err)
    petIlvlSearchStatus.textContent = "Failed to load pets (check connection)"
    petSearchCache = []
  } finally {
    petSearchLoading = false
  }
  return petSearchCache
}

function renderPetSearchResults(results) {
  petIlvlSearchResults.innerHTML = ""
  if (!results.length) {
    const div = document.createElement("div")
    div.className = "muted tiny"
    div.textContent = "No matches."
    petIlvlSearchResults.appendChild(div)
    return
  }
  results.forEach((row) => {
    const div = document.createElement("div")
    div.className = "search-result"

    // Apply discount percentage to the average price
    const pct = discountPercent() / 100
    const recommendedPrice = Math.round(Number(row.desiredPrice || 0) * pct)

    const innerDiv = document.createElement("div")
    const nameDiv = document.createElement("div")
    const strong = document.createElement("strong")
    strong.textContent = row.itemName
    nameDiv.appendChild(strong)
    innerDiv.appendChild(nameDiv)

    const metaDiv = document.createElement("div")
    metaDiv.className = "meta"
    metaDiv.textContent = `ID: ${row.itemID} • Recommended: ${recommendedPrice}`
    innerDiv.appendChild(metaDiv)

    div.appendChild(innerDiv)
    const btn = document.createElement("button")
    btn.textContent = "Use"
    btn.className = "primary"
    btn.onclick = () => {
      const form = document.getElementById("pet-ilvl-form")
      form.petID.value = row.itemID
      form.price.value = recommendedPrice
      ensurePetName(String(row.itemID), row.itemName)
      showView("pet-ilvl")
    }
    div.appendChild(btn)
    petIlvlSearchResults.appendChild(div)
  })
}

async function handlePetSearch() {
  const term = (petIlvlSearchInput.value || "").toLowerCase().trim()
  if (!term) {
    petIlvlSearchStatus.textContent = "Enter a search term."
    return
  }
  const pets = await fetchPetNames()
  if (!pets.length) return
  updateSuggestions(petIlvlSearchInput, petIlvlSearchSuggest, pets)
  const matches = pets
    .filter((x) => x.itemName && x.itemName.toLowerCase().includes(term))
    .slice(0, 30)
  petIlvlSearchStatus.textContent = `Showing ${matches.length} results for "${term}"`
  renderPetSearchResults(matches)
}

async function saveMegaData(skipValidation = false, options = {}) {
  const data = readMegaForm()

  if (!skipValidation) {
    const telegramOn = Boolean(data.TELEGRAM_ALERTS_ENABLED)
    const inAppOn = Boolean(data.IN_APP_ALERTS_ENABLED)
    if (!options.vendorOnly && !telegramOn && !inAppOn) {
      showToast(
        "Enable at least one: Send alerts to Telegram or Show alerts in the app.",
        "error"
      )
      return false
    }

    const requiredApiFields = {
      WOW_CLIENT_ID: {
        value: (data.WOW_CLIENT_ID || "").trim(),
        field: megaForm.WOW_CLIENT_ID,
        label: "WoW Client ID",
      },
      WOW_CLIENT_SECRET: {
        value: (data.WOW_CLIENT_SECRET || "").trim(),
        field: megaForm.WOW_CLIENT_SECRET,
        label: "WoW Client Secret",
      },
    }

    for (const { value, field, label } of Object.values(requiredApiFields)) {
      if (!value) {
        const errorMsg = `${label} cannot be empty.`
        showToast(errorMsg, "error")
        field?.focus()
        return false
      }
      if (value.length < 20) {
        const errorMsg = `${label} appears to be invalid.`
        showToast(errorMsg, "error")
        field?.focus()
        return false
      }
    }

    if (telegramOn) {
      const botToken = (data.TELEGRAM_BOT_TOKEN || "").trim()
      const chatId = (data.TELEGRAM_CHAT_ID || "").trim()
      if (!botToken || !chatId) {
        showToast(
          "Telegram Bot Token and Chat ID cannot be empty when Telegram alerts are enabled.",
          "error"
        )
        ;(botToken
          ? megaForm.TELEGRAM_CHAT_ID
          : megaForm.TELEGRAM_BOT_TOKEN
        )?.focus()
        return false
      }
    }

    // Validate that Client ID and Secret are not the same
    if (
      requiredApiFields.WOW_CLIENT_ID.value ===
      requiredApiFields.WOW_CLIENT_SECRET.value
    ) {
      const errorMsg = "Client ID and Secret cannot be the same value."
      showToast(errorMsg, "error")
      megaForm.WOW_CLIENT_SECRET.focus()
      return false
    }

    // Validate WOW_REGION
    const validRegions = [
      "EU",
      "NA",
      "EUCLASSIC",
      "NACLASSIC",
      "NASODCLASSIC",
      "EUSODCLASSIC",
    ]
    const region = (data.WOW_REGION || "").trim()
    if (!validRegions.includes(region)) {
      const errorMsg = `WOW region must be either 'NA', 'EU', 'NACLASSIC', 'EUCLASSIC', 'EUSODCLASSIC' or 'NASODCLASSIC'.`
      showToast(errorMsg, "error")
      megaForm.WOW_REGION.focus()
      return false
    }

    // Validate all integer fields
    const integerFields = {
      MEGA_THREADS: {
        value: data.MEGA_THREADS,
        field: megaForm.MEGA_THREADS,
        label: "Threads",
      },
      SCAN_TIME_MIN: {
        value: data.SCAN_TIME_MIN,
        field: megaForm.SCAN_TIME_MIN,
        label: "Scan start offset",
      },
      SCAN_TIME_MAX: {
        value: data.SCAN_TIME_MAX,
        field: megaForm.SCAN_TIME_MAX,
        label: "Scan end offset",
      },
      DISCOUNT_PERCENT: {
        value: data.DISCOUNT_PERCENT,
        field: megaForm.DISCOUNT_PERCENT,
        label: "Discount vs Average",
      },
      TOKEN_PRICE: {
        value: data.TOKEN_PRICE,
        field: megaForm.TOKEN_PRICE,
        label: "Token alert min price",
      },
      MAX_IN_APP_ALERTS: {
        value: data.MAX_IN_APP_ALERTS,
        field: megaForm.MAX_IN_APP_ALERTS,
        label: "Max in-app alerts",
      },
      MAX_TELEGRAM_MESSAGES_PER_30_SECONDS: {
        value: data.MAX_TELEGRAM_MESSAGES_PER_30_SECONDS,
        field: megaForm.MAX_TELEGRAM_MESSAGES_PER_30_SECONDS,
        label: "Max Telegram messages per 30 seconds",
      },
      ALERT_SOUND_VOLUME: {
        value: data.ALERT_SOUND_VOLUME,
        field: megaForm.ALERT_SOUND_VOLUME,
        label: "Alert sound volume",
      },
      MIN_VENDOR_PROFIT_COPPER: {
        value: data.MIN_VENDOR_PROFIT_COPPER,
        field: megaForm.MIN_VENDOR_PROFIT_GOLD,
        label: "Minimum vendor profit per item",
      },
      MIN_VENDOR_TOTAL_PROFIT_COPPER: {
        value: data.MIN_VENDOR_TOTAL_PROFIT_COPPER,
        field: megaForm.MIN_VENDOR_TOTAL_PROFIT_GOLD,
        label: "Minimum total vendor profit per realm",
      },
    }

    for (const [key, { value, field, label }] of Object.entries(
      integerFields
    )) {
      if (value === "" || value === null || value === undefined) {
        const errorMsg = `${label} is required and must be an integer.`
        showToast(errorMsg, "error")
        field?.focus()
        return false
      }

      const numValue = Number(value)
      if (Number.isNaN(numValue) || !Number.isInteger(numValue)) {
        const errorMsg = `${label} should be an integer.`
        showToast(errorMsg, "error")
        field?.focus()
        return false
      }
    }

    // Validate discount percent range (1-99)
    const discount = Number(data.DISCOUNT_PERCENT)
    if (!(1 <= discount && discount <= 99)) {
      const errorMsg = "Discount vs Average must be between 1 and 99."
      showToast(errorMsg, "error")
      megaForm.DISCOUNT_PERCENT.focus()
      return false
    }

    const marketDiscount = Number(data.MARKET_SCAN_MIN_DISCOUNT_PERCENT)
    if (marketDiscount < 0 || marketDiscount > 99) {
      showToast("Market minimum discount must be from 0% to 99%.", "error")
      marketMinDiscount?.focus()
      return false
    }
    const marketSaleRate = Number(data.MARKET_SCAN_MIN_SALE_RATE_PERCENT)
    if (marketSaleRate < 0 || marketSaleRate > 100) {
      showToast("Market minimum sale rate must be from 0% to 100%.", "error")
      marketMinSaleRate?.focus()
      return false
    }
    if (
      !Number.isSafeInteger(data.MARKET_SCAN_MIN_PROFIT_COPPER) ||
      data.MARKET_SCAN_MIN_PROFIT_COPPER < 0
    ) {
      showToast("Market minimum profit must be zero or more.", "error")
      marketMinProfitGold?.focus()
      return false
    }
    if (
      !Number.isSafeInteger(data.MARKET_SCAN_MAX_BUYOUT_COPPER) ||
      data.MARKET_SCAN_MAX_BUYOUT_COPPER < 0
    ) {
      showToast("Market maximum buyout must be zero or more.", "error")
      marketMaxBuyoutGold?.focus()
      return false
    }
    if (
      !Number.isInteger(data.MARKET_SCAN_RESULT_LIMIT) ||
      data.MARKET_SCAN_RESULT_LIMIT < 1 ||
      data.MARKET_SCAN_RESULT_LIMIT > 1000
    ) {
      showToast("Market maximum results must be from 1 to 1,000.", "error")
      marketResultLimit?.focus()
      return false
    }

    const maxInApp = Number(data.MAX_IN_APP_ALERTS)
    if (maxInApp < 1 || maxInApp > MAX_IN_APP_ALERTS_HARD_CAP) {
      showToast(
        `Max in-app alerts must be an integer from 1 to ${MAX_IN_APP_ALERTS_HARD_CAP}.`,
        "error"
      )
      megaForm.MAX_IN_APP_ALERTS?.focus()
      return false
    }

    const maxTelegram = Number(data.MAX_TELEGRAM_MESSAGES_PER_30_SECONDS)
    if (
      maxTelegram < 1 ||
      maxTelegram > MAX_TELEGRAM_MESSAGES_PER_30_SECONDS_HARD_CAP
    ) {
      showToast(
        `Max Telegram messages per 30 seconds must be an integer from 1 to ${MAX_TELEGRAM_MESSAGES_PER_30_SECONDS_HARD_CAP}.`,
        "error"
      )
      megaForm.MAX_TELEGRAM_MESSAGES_PER_30_SECONDS?.focus()
      return false
    }

    const soundVolume = Number(data.ALERT_SOUND_VOLUME)
    if (soundVolume < 1 || soundVolume > 100) {
      showToast("Alert sound volume must be an integer from 1 to 100.", "error")
      megaForm.ALERT_SOUND_VOLUME?.focus()
      return false
    }

    const moneyParts = [
      ["MIN_VENDOR_PROFIT", "Minimum vendor profit per item"],
      ["MIN_VENDOR_TOTAL_PROFIT", "Minimum total vendor profit per realm"],
    ]
    for (const [prefix, label] of moneyParts) {
      const gold = Number(megaForm.elements[`${prefix}_GOLD`]?.value)
      const silver = Number(megaForm.elements[`${prefix}_SILVER`]?.value)
      const copper = Number(megaForm.elements[`${prefix}_COPPER_PART`]?.value)
      if (
        !Number.isSafeInteger(gold) ||
        gold < 0 ||
        !Number.isInteger(silver) ||
        silver < 0 ||
        silver > 99 ||
        !Number.isInteger(copper) ||
        copper < 0 ||
        copper > 99 ||
        !Number.isSafeInteger(data[`${prefix}_COPPER`])
      ) {
        showToast(
          `${label} must use whole numbers (silver/copper 0–99).`,
          "error"
        )
        megaForm.elements[`${prefix}_GOLD`]?.focus()
        return false
      }
    }
  }

  state.megaData = await window.aaa.saveMegaData(data)
  renderMegaForm(state.megaData)
  trimAlertEmbedHistoryToLimit()
  if (!skipValidation) {
    showToast("Settings saved successfully!", "success", 2000)
  }
  return true
}

async function removeItem(id) {
  delete state.desiredItems[id]
  state.desiredItems = await window.aaa.saveItems(state.desiredItems)
  renderItemList()
}

async function removeIlvlRule(idx) {
  state.ilvlList.splice(idx, 1)
  state.ilvlList = await window.aaa.saveIlvl(state.ilvlList)
  renderIlvlRules()
}

async function removePetIlvlRule(idx) {
  state.petIlvlList.splice(idx, 1)
  state.petIlvlList = await window.aaa.savePetIlvl(state.petIlvlList)
  renderPetIlvlRules()
}

// Event wiring
document.getElementById("item-form").addEventListener("submit", async (e) => {
  e.preventDefault()
  const form = e.target
  const id = form.id.value.trim()
  const price = Number(form.price.value)

  // Validation
  if (!id || form.price.value === "") {
    const errorMsg = "All fields are required."
    showToast(errorMsg, "error")
    form.id.focus()
    return
  }

  if (Number.isNaN(price)) {
    const errorMsg = "Item ID and Price should be numbers."
    showToast(errorMsg, "error")
    form.price.focus()
    return
  }

  const itemIdInt = Number(id)
  if (!(1 <= itemIdInt && itemIdInt <= 500000)) {
    const errorMsg = "Item ID must be between 1 and 500000."
    showToast(errorMsg, "error")
    form.id.focus()
    return
  }

  if (!(0 <= price && price <= 10000000)) {
    const errorMsg = "Price must be between 0 and 10 million."
    showToast(errorMsg, "error")
    form.price.focus()
    return
  }

  state.desiredItems[id] = price
  // try to keep name map
  ensureItemName(id)
  state.desiredItems = await window.aaa.saveItems(state.desiredItems)
  renderItemList()
  form.reset()
  showToast("Item saved successfully!", "success", 2000)
})

document.getElementById("ilvl-form").addEventListener("submit", async (e) => {
  e.preventDefault()
  const form = e.target

  // Validation
  const ilvlStr = form.ilvl.value.trim()
  const maxIlvlStr = form.max_ilvl.value.trim()
  const buyoutStr = form.buyout.value.trim()

  if (!ilvlStr || !buyoutStr) {
    const errorMsg = "Both ilvl and buyout fields are required."
    showToast(errorMsg, "error")
    form.ilvl.focus()
    return
  }

  const ilvl = Number(ilvlStr)
  const maxIlvl = Number(maxIlvlStr) || 10000
  const buyout = Number(buyoutStr)

  if (Number.isNaN(ilvl) || Number.isNaN(maxIlvl) || Number.isNaN(buyout)) {
    const errorMsg =
      "Min Ilvl, Max Ilvl, and price should be numbers. No decimals."
    showToast(errorMsg, "error")
    form.ilvl.focus()
    return
  }

  if (!(1 <= ilvl && ilvl <= 999)) {
    const errorMsg = "Ilvl must be between 1 and 999."
    showToast(errorMsg, "error")
    form.ilvl.focus()
    return
  }

  if (!(ilvl <= maxIlvl && maxIlvl <= 10000)) {
    const errorMsg = "Max Ilvl must be between Ilvl and a max of 10000."
    showToast(errorMsg, "error")
    form.max_ilvl.focus()
    return
  }

  if (!(1 <= buyout && buyout <= 10000000)) {
    const errorMsg = "Price must be between 1 and 10 million."
    showToast(errorMsg, "error")
    form.buyout.focus()
    return
  }

  // Validate item IDs if provided
  const itemIdsText = form.item_ids.value.trim()
  let itemIds = []
  if (itemIdsText) {
    try {
      itemIds = parseNums(itemIdsText)
      if (!itemIds.every((id) => 1 <= id && id <= 500000)) {
        const errorMsg = "All item IDs should be between 1 and 500,000."
        showToast(errorMsg, "error")
        form.item_ids.focus()
        return
      }
    } catch (err) {
      // parseNums now throws with a descriptive error message
      showToast(err.message || "Item IDs should be numbers.", "error")
      form.item_ids.focus()
      return
    }
  }

  // Validate player levels
  const minLevel = Number(form.required_min_lvl.value) || 1
  const maxLevel = Number(form.required_max_lvl.value) || 1000

  if (!(1 <= minLevel && minLevel <= 999)) {
    const errorMsg = "Min level must be between 1 and 999."
    showToast(errorMsg, "error")
    form.required_min_lvl.focus()
    return
  }

  if (!(1 <= maxLevel && maxLevel <= 999)) {
    const errorMsg = "Max level must be between 1 and 999."
    showToast(errorMsg, "error")
    form.required_max_lvl.focus()
    return
  }

  if (maxLevel < minLevel) {
    const errorMsg = "Max level must be greater than or equal to Min level."
    showToast(errorMsg, "error")
    form.required_max_lvl.focus()
    return
  }

  // Validate bonus_lists if provided
  let bonusLists = []
  const bonusListsText = form.bonus_lists.value.trim()
  if (bonusListsText) {
    try {
      bonusLists = parseNums(bonusListsText)
    } catch (err) {
      const errorMsg = "Bonus lists should be comma-separated numbers."
      showToast(errorMsg, "error")
      form.bonus_lists.focus()
      return
    }
  }

  // Validate modifier filter if provided
  let modifierValues = []
  let modifierObjects = []
  const modifierValuesText = form.modifier_values.value.trim()
  if (modifierValuesText) {
    try {
      const parsed = parseModifierFilterInput(modifierValuesText)
      modifierValues = parsed.modifierValues
      modifierObjects = parsed.modifierObjects
    } catch (err) {
      const errorMsg = err?.message || "Modifiers should be valid JSON."
      showToast(errorMsg, "error")
      form.modifier_values.focus()
      return
    }
  }

  const rule = {
    ilvl: ilvl,
    max_ilvl: maxIlvl,
    buyout: buyout,
    sockets: form.sockets.checked,
    speed: form.speed.checked,
    leech: form.leech.checked,
    avoidance: form.avoidance.checked,
    crit: form.crit.checked,
    haste: form.haste.checked,
    mastery: form.mastery.checked,
    versatility: form.versatility.checked,
    item_ids: itemIds,
    bonus_lists: bonusLists,
    modifier_values: modifierValues,
    modifier_objects: modifierObjects,
    required_min_lvl: minLevel,
    required_max_lvl: maxLevel,
  }

  if (
    editingIlvlIndex !== null &&
    editingIlvlIndex >= 0 &&
    editingIlvlIndex < state.ilvlList.length
  ) {
    state.ilvlList[editingIlvlIndex] = rule
    editingIlvlIndex = null
  } else {
    state.ilvlList.push(rule)
  }
  state.ilvlList = await window.aaa.saveIlvl(state.ilvlList)
  renderIlvlRules()
  clearIlvlForm()
  appendLog("Ilvl rule saved successfully\n")
  showToast("Rule saved successfully!", "success", 2000)
})

document
  .getElementById("pet-ilvl-form")
  .addEventListener("submit", async (e) => {
    e.preventDefault()
    const form = e.target

    // Validation
    const petIdStr = form.petID.value.trim()
    const priceStr = form.price.value.trim()
    const minLevelStr = form.minLevel.value.trim()

    if (!petIdStr || !priceStr || !minLevelStr) {
      const errorMsg = "Please set a pet level (1-25)"
      showToast(errorMsg, "error")
      form.minLevel.focus()
      return
    }

    const petID = Number(petIdStr)
    const price = Number(priceStr)
    const minLevel = Number(minLevelStr)
    // Get minQuality from dropdown (already an integer string)
    const minQuality =
      form.minQuality.value === "" ? -1 : Number(form.minQuality.value)

    if (
      Number.isNaN(petID) ||
      Number.isNaN(price) ||
      Number.isNaN(minLevel) ||
      Number.isNaN(minQuality)
    ) {
      const errorMsg = "Pet ID, Price, and Min Level should be numbers."
      showToast(errorMsg, "error")
      form.petID.focus()
      return
    }

    if (!(1 <= petID && petID <= 10000)) {
      const errorMsg = "Pet ID must be between 1 and 10000"
      showToast(errorMsg, "error")
      form.petID.focus()
      return
    }

    if (price <= 0) {
      const errorMsg = "Price must be greater than 0"
      showToast(errorMsg, "error")
      form.price.focus()
      return
    }

    if (!(1 <= minLevel && minLevel <= 25)) {
      const errorMsg = "Minimum level must be between 1 and 25"
      showToast(errorMsg, "error")
      form.minLevel.focus()
      return
    }

    if (!(-1 <= minQuality && minQuality <= 3)) {
      const errorMsg = "Minimum quality must be between -1 and 3"
      showToast(errorMsg, "error")
      form.minQuality.focus()
      return
    }

    // Get excluded breeds from checkboxes
    const excludeBreeds = readExcludeBreedsArray()

    const rule = {
      petID: petID,
      price: price,
      minLevel: minLevel,
      minQuality: minQuality,
      excludeBreeds: excludeBreeds,
    }
    if (
      editingPetIlvlIndex !== null &&
      editingPetIlvlIndex >= 0 &&
      editingPetIlvlIndex < state.petIlvlList.length
    ) {
      state.petIlvlList[editingPetIlvlIndex] = rule
      editingPetIlvlIndex = null
    } else {
      state.petIlvlList.push(rule)
    }
    ensurePetName(rule.petID)
    state.petIlvlList = await window.aaa.savePetIlvl(state.petIlvlList)
    renderPetIlvlRules()
    clearPetIlvlForm()
    showToast("Pet rule saved successfully!", "success", 2000)
  })

// Add event listeners for "New Item" buttons
document.getElementById("new-ilvl-btn")?.addEventListener("click", () => {
  clearIlvlForm()
})

document.getElementById("new-pet-ilvl-btn")?.addEventListener("click", () => {
  clearPetIlvlForm()
})

// Restore backup button handlers
restoreBackupBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.listBackups("megaData")
    if (result.error) {
      appendLog(`Failed to list backups: ${result.error}\n`)
      showToast(`Failed to list backups: ${result.error}`, "error", 5000)
      return
    }
    const backups = result.backups || []
    showBackupModal("Select Backup to Restore", backups, async (backup) => {
      if (
        confirm(
          `Restore backup from ${backup.displayDate}? This will replace your current settings.`
        )
      ) {
        try {
          const restoreResult = await window.aaa.restoreBackup(
            "megaData",
            backup.filename
          )
          if (restoreResult.error) {
            appendLog(`Failed to restore backup: ${restoreResult.error}\n`)
            showToast(
              `Failed to restore backup: ${restoreResult.error}`,
              "error",
              5000
            )
          } else {
            await loadState()
            flashButton(restoreBackupBtn, "Restored!")
            showToast("Backup restored successfully", "success", 3000)
          }
        } catch (err) {
          appendLog(`Restore error: ${err}\n`)
          showToast(`Restore error: ${err.message}`, "error", 5000)
        }
      }
    })
  } catch (err) {
    appendLog(`Failed to load backups: ${err}\n`)
    showToast(`Failed to load backups: ${err.message}`, "error", 5000)
  }
})

restoreBackupItemsBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.listBackups("desiredItems")
    if (result.error) {
      appendLog(`Failed to list backups: ${result.error}\n`)
      showToast(`Failed to list backups: ${result.error}`, "error", 5000)
      return
    }
    const backups = result.backups || []
    showBackupModal("Select Backup to Restore", backups, async (backup) => {
      if (
        confirm(
          `Restore backup from ${backup.displayDate}? This will replace your current items.`
        )
      ) {
        try {
          const restoreResult = await window.aaa.restoreBackup(
            "desiredItems",
            backup.filename
          )
          if (restoreResult.error) {
            appendLog(`Failed to restore backup: ${restoreResult.error}\n`)
            showToast(
              `Failed to restore backup: ${restoreResult.error}`,
              "error",
              5000
            )
          } else {
            await loadState()
            flashButton(restoreBackupItemsBtn, "Restored!")
            showToast("Backup restored successfully", "success", 3000)
          }
        } catch (err) {
          appendLog(`Restore error: ${err}\n`)
          showToast(`Restore error: ${err.message}`, "error", 5000)
        }
      }
    })
  } catch (err) {
    appendLog(`Failed to load backups: ${err}\n`)
    showToast(`Failed to load backups: ${err.message}`, "error", 5000)
  }
})

restoreBackupIlvlBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.listBackups("ilvlList")
    if (result.error) {
      appendLog(`Failed to list backups: ${result.error}\n`)
      showToast(`Failed to list backups: ${result.error}`, "error", 5000)
      return
    }
    const backups = result.backups || []
    showBackupModal("Select Backup to Restore", backups, async (backup) => {
      if (
        confirm(
          `Restore backup from ${backup.displayDate}? This will replace your current ilvl rules.`
        )
      ) {
        try {
          const restoreResult = await window.aaa.restoreBackup(
            "ilvlList",
            backup.filename
          )
          if (restoreResult.error) {
            appendLog(`Failed to restore backup: ${restoreResult.error}\n`)
            showToast(
              `Failed to restore backup: ${restoreResult.error}`,
              "error",
              5000
            )
          } else {
            await loadState()
            flashButton(restoreBackupIlvlBtn, "Restored!")
            showToast("Backup restored successfully", "success", 3000)
          }
        } catch (err) {
          appendLog(`Restore error: ${err}\n`)
          showToast(`Restore error: ${err.message}`, "error", 5000)
        }
      }
    })
  } catch (err) {
    appendLog(`Failed to load backups: ${err}\n`)
    showToast(`Failed to load backups: ${err.message}`, "error", 5000)
  }
})

restoreBackupPetsBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.listBackups("petIlvlList")
    if (result.error) {
      appendLog(`Failed to list backups: ${result.error}\n`)
      showToast(`Failed to list backups: ${result.error}`, "error", 5000)
      return
    }
    const backups = result.backups || []
    showBackupModal("Select Backup to Restore", backups, async (backup) => {
      if (
        confirm(
          `Restore backup from ${backup.displayDate}? This will replace your current pet rules.`
        )
      ) {
        try {
          const restoreResult = await window.aaa.restoreBackup(
            "petIlvlList",
            backup.filename
          )
          if (restoreResult.error) {
            appendLog(`Failed to restore backup: ${restoreResult.error}\n`)
            showToast(
              `Failed to restore backup: ${restoreResult.error}`,
              "error",
              5000
            )
          } else {
            await loadState()
            flashButton(restoreBackupPetsBtn, "Restored!")
            showToast("Backup restored successfully", "success", 3000)
          }
        } catch (err) {
          appendLog(`Restore error: ${err}\n`)
          showToast(`Restore error: ${err.message}`, "error", 5000)
        }
      }
    })
  } catch (err) {
    appendLog(`Failed to load backups: ${err}\n`)
    showToast(`Failed to load backups: ${err.message}`, "error", 5000)
  }
})

// Reset button handlers
resetSettingsBtn?.addEventListener("click", async () => {
  if (
    confirm(
      "Reset all settings to defaults? This will clear all your current settings."
    )
  ) {
    await window.aaa.resetMegaData()
    await loadState()
    flashButton(resetSettingsBtn, "Reset!")
  }
})

resetItemsBtn?.addEventListener("click", async () => {
  if (
    confirm("Clear all items? This will remove all items from your snipe list.")
  ) {
    await window.aaa.resetItems()
    await loadState()
    flashButton(resetItemsBtn, "Reset!")
  }
})

resetIlvlBtn?.addEventListener("click", async () => {
  if (
    confirm("Clear all ilvl rules? This will remove all ilvl sniping rules.")
  ) {
    await window.aaa.resetIlvl()
    await loadState()
    flashButton(resetIlvlBtn, "Reset!")
  }
})

resetPetsBtn?.addEventListener("click", async () => {
  if (confirm("Clear all pet rules? This will remove all pet sniping rules.")) {
    await window.aaa.resetPetIlvl()
    await loadState()
    flashButton(resetPetsBtn, "Reset!")
  }
})

saveSettingsBtn.addEventListener("click", async () => {
  const saved = await saveMegaData()
  if (saved) {
    flashButton(saveSettingsBtn, "Saved ✓")
  }
})

reloadBtn.addEventListener("click", async () => {
  await loadState()
  flashButton(reloadBtn, "Reloaded ✓")
})

// Navigation history management
function updateNavigationButtons() {
  window.aaa.canGoBack().then((canBack) => {
    if (backBtn) backBtn.disabled = !canBack
  })
  window.aaa.canGoForward().then((canForward) => {
    if (forwardBtn) forwardBtn.disabled = !canForward
  })
}

backBtn?.addEventListener("click", async () => {
  await window.aaa.goBack()
  updateNavigationButtons()
})

forwardBtn?.addEventListener("click", async () => {
  await window.aaa.goForward()
  updateNavigationButtons()
})

// Update navigation buttons on navigation events
window.addEventListener("popstate", updateNavigationButtons)
// Initialize navigation buttons on startup
updateNavigationButtons()

async function ensureRealmListForRun() {
  const region = state.megaData?.WOW_REGION || "EU"
  const realms = state.realmLists[region] || {}
  if (Object.keys(realms).length > 0) return true

  if (!window.REALM_DATA) {
    showToast("Realm data is not available yet. Please try again.", "error")
    return false
  }
  const defaultList = window.REALM_DATA.getRealmListByRegion(region)
  if (!defaultList) {
    showToast(`No default realm list is available for ${region}.`, "error")
    return false
  }
  state.realmLists[region] = { ...defaultList }
  await saveRealmList(region)
  renderRealmList()
  return true
}

async function launchAlertRun(run, options = {}) {
  const saved = await saveMegaData(false, options)
  if (!saved) return false
  if (!(await ensureRealmListForRun())) return false

  const result = await run()
  if (result?.alreadyRunning) {
    showToast("A scan is already running.", "error")
    return false
  }
  if (result?.error) {
    showToast(`Could not start scan: ${result.error}`, "error")
    return false
  }
  setRunning(true)
  return true
}

startBtn.addEventListener("click", async () => {
  continuousMarketFindingsSeen.clear()
  continuousVendorFindingsSeen.clear()
  await launchAlertRun(() => window.aaa.runMega())
})

debugScanBtn?.addEventListener("click", async () => {
  const started = await launchAlertRun(() => window.aaa.runDebugScan())
  if (started) {
    showToast(
      "Debug scan started. It will stop automatically after one pass.",
      "success"
    )
  }
})

vendorScanBtn?.addEventListener("click", async () => {
  vendoringResults.clear()
  selectedVendoringResults.clear()
  renderVendoringResults()
  const started = await launchAlertRun(() => window.aaa.runVendorScan(), {
    vendorOnly: true,
  })
  if (started) {
    showView("vendoring")
    showToast(
      "Vendor-only scan started in AAA with Telegram notifications off. It will stop automatically after one pass.",
      "success"
    )
  }
})

stopBtn.addEventListener("click", async () => {
  await window.aaa.stopMega()
  setRunning(false)
})

itemSearchBtn.addEventListener("click", handleItemSearch)
itemSearchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault()
    handleItemSearch()
  }
})

ilvlSearchBtn.addEventListener("click", handleIlvlSearch)
ilvlSearchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault()
    handleIlvlSearch()
  }
})

petIlvlSearchBtn.addEventListener("click", handlePetSearch)
petIlvlSearchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault()
    handlePetSearch()
  }
})

itemSearchInput.addEventListener("input", async () => {
  if (!itemSearchCache) await fetchItemNames()
  updateSuggestions(itemSearchInput, itemSearchSuggest, itemSearchCache || [])
})
ilvlSearchInput.addEventListener("input", async () => {
  if (!itemSearchCache) await fetchItemNames()
  updateSuggestions(ilvlSearchInput, ilvlSearchSuggest, itemSearchCache || [])
})
petIlvlSearchInput.addEventListener("input", async () => {
  if (!petSearchCache) await fetchPetNames()
  updateSuggestions(
    petIlvlSearchInput,
    petIlvlSearchSuggest,
    petSearchCache || []
  )
})

itemSearchInput.addEventListener("focus", () => fetchItemNames())
ilvlSearchInput.addEventListener("focus", () => fetchItemNames())
petIlvlSearchInput.addEventListener("focus", () => fetchPetNames())
marketDealForm?.addEventListener("submit", (event) => {
  event.preventDefault()
  runMarketDealScan()
})
marketItemListScanBtn?.addEventListener("click", () => {
  runMarketShoppingListScan("items")
})
marketPetListScanBtn?.addEventListener("click", () => {
  runMarketShoppingListScan("pets")
})
marketWorkspaceTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    showMarketWorkspacePanel(tab.dataset.marketPanel)
    if (tab.dataset.marketPanel === "browse" && !marketBrowseData) {
      runMarketBrowse()
    }
  })
})
marketBrowseForm?.addEventListener("submit", (event) => {
  event.preventDefault()
  runMarketBrowse()
})
marketRefreshTypes?.addEventListener("click", refreshVisibleMarketTypes)
document.querySelectorAll("[data-market-browse-sort]").forEach((button) => {
  button.addEventListener("click", () => {
    const key = button.dataset.marketBrowseSort
    marketBrowseSort = {
      key,
      direction:
        marketBrowseSort.key === key && marketBrowseSort.direction === "asc"
          ? "desc"
          : "asc",
    }
    if (marketBrowseData) renderMarketBrowseResults(marketBrowseData)
  })
})
marketItemClass?.addEventListener("change", () => {
  populateMarketSubclassFilters()
})
marketDashboardForm?.addEventListener("submit", (event) => {
  event.preventDefault()
  runMarketDashboard()
})
alertScenarioType?.addEventListener("change", syncAlertScenarioFieldVisibility)
alertScenarioCancel?.addEventListener("click", resetAlertScenarioForm)
alertScenarioForm?.addEventListener("submit", async (event) => {
  event.preventDefault()
  try {
    const id = String(alertScenarioId?.value || "").trim()
    const scenario = {
      id,
      name: String(alertScenarioName?.value || "").trim(),
      type: alertScenarioType?.value || "market",
      enabled: Boolean(alertScenarioEnabled?.checked),
      minDiscountPercent: Number(alertScenarioDiscount?.value || 0),
      minProfitCopper:
        Math.max(0, Number(alertScenarioProfit?.value || 0)) * 10000,
      minSaleRate: Math.max(0, Number(alertScenarioSaleRate?.value || 0)) / 100,
      maxBuyoutCopper:
        Math.max(0, Number(alertScenarioMaxBuyout?.value || 0)) * 10000,
      minVendorUnitProfitCopper:
        Math.max(0, Number(alertScenarioVendorUnit?.value || 0)) * 10000,
      minVendorRealmProfitCopper:
        Math.max(0, Number(alertScenarioVendorRealm?.value || 0)) * 10000,
      itemDiscountOverrides: parseScenarioOverrides(
        alertScenarioOverrides?.value
      ),
    }
    const scenarios = id
      ? state.alertScenarios.map((entry) =>
          entry.id === id ? scenario : entry
        )
      : [...state.alertScenarios, scenario]
    await saveAlertScenarios(scenarios, `${scenario.name} saved.`)
    resetAlertScenarioForm()
  } catch (error) {
    if (alertScenarioStatus) {
      alertScenarioStatus.textContent = `Could not save scenario: ${
        error.message || error
      }`
    }
  }
})

// Realm list functions
function formatRealmUpdateDate(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Unknown"
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  })
}

function formatRealmUpdateAge(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Unknown"
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ${minutes % 60}m ago`
  const days = Math.floor(hours / 24)
  return `${days}d ${hours % 24}h ago`
}

function formatMarketCopper(value) {
  const amount = Math.max(0, Math.trunc(Number(value) || 0))
  if (!amount) return "—"
  const { gold, silver, copper } = splitCopper(amount)
  return `${gold.toLocaleString()}g ${silver}s ${copper}c`
}

function formatMarketPercent(value) {
  const rate = Number(value)
  if (!Number.isFinite(rate)) return "—"
  const percent = rate * 100
  const decimals = percent >= 10 ? 1 : 2
  return `${percent.toFixed(decimals).replace(/\.0+$/, "")}%`
}

function wowheadItemUrl(itemId) {
  const id = Number(itemId)
  return Number.isInteger(id) && id > 0
    ? `https://www.wowhead.com/item=${id}`
    : ""
}

function marketDataItemUrl(itemId) {
  const id = Number(itemId)
  return Number.isInteger(id) && id > 0
    ? `https://saddlebagexchange.com/wow/item-data/${id}`
    : ""
}

function compactItemLinks(itemId) {
  const wowhead = wowheadItemUrl(itemId)
  const marketData = marketDataItemUrl(itemId)
  return [
    wowhead ? `[Wowhead](${wowhead})` : "",
    marketData ? `[Market data](${marketData})` : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

function appendMarketCell(row, value, detail = "", href = "") {
  const cell = document.createElement("td")
  const main = document.createElement(href ? "a" : "span")
  main.textContent = String(value)
  if (href) {
    main.className = "market-item-link"
    main.href = href
    main.target = "_blank"
    main.rel = "noopener noreferrer"
  }
  cell.appendChild(main)
  if (detail) {
    const secondary = document.createElement("span")
    secondary.className = "market-cell-detail"
    secondary.textContent = String(detail)
    cell.appendChild(secondary)
  }
  row.appendChild(cell)
  return cell
}

function marketRealmNames(value) {
  return Array.isArray(value) && value.length
    ? value.join(", ")
    : "Unknown realm"
}

function resolvedMarketItemName(row) {
  const supplied = String(row?.itemName || "").trim()
  const isPlaceholder = !supplied || /^Item\s+\d+$/i.test(supplied)
  return isPlaceholder
    ? itemNameMap[String(row?.itemId)] || supplied || `Item ${row?.itemId}`
    : supplied
}

function resolvedMarketPetName(row) {
  return (
    String(row?.petName || "").trim() ||
    petNameMap[String(row?.petId)] ||
    `Pet ${row?.petId}`
  )
}

function marketCell(main, detail = "", href = "") {
  return { main, detail, href }
}

function showMarketWorkspacePanel(name) {
  for (const tab of marketWorkspaceTabs) {
    const active = tab.dataset.marketPanel === name
    tab.classList.toggle("active", active)
    tab.setAttribute("aria-selected", String(active))
  }
  for (const panel of marketWorkspacePanels) {
    panel.hidden = panel.dataset.marketPanelContent !== name
  }
}

function populateMarketClassFilters(filters = []) {
  if (!marketItemClass || !marketItemSubclass) return
  const selectedClass = marketItemClass.value
  marketItemClass.innerHTML = '<option value="">All item types</option>'
  for (const itemClass of filters) {
    const option = document.createElement("option")
    option.value = String(itemClass.id)
    option.textContent = itemClass.name
    marketItemClass.appendChild(option)
  }
  if (filters.some((itemClass) => String(itemClass.id) === selectedClass)) {
    marketItemClass.value = selectedClass
  }
  populateMarketSubclassFilters(filters)
}

function populateMarketSubclassFilters(
  filters = marketBrowseData?.filters || []
) {
  if (!marketItemClass || !marketItemSubclass) return
  const selected = marketItemSubclass.value
  const itemClass = filters.find(
    (entry) => String(entry.id) === marketItemClass.value
  )
  marketItemSubclass.innerHTML = '<option value="">All subtypes</option>'
  for (const subtype of itemClass?.subtypes || []) {
    const option = document.createElement("option")
    option.value = String(subtype.id)
    option.textContent = subtype.name
    marketItemSubclass.appendChild(option)
  }
  marketItemSubclass.disabled = !itemClass
  if (itemClass?.subtypes?.some((entry) => String(entry.id) === selected)) {
    marketItemSubclass.value = selected
  }
}

function openMarketDashboardForItem(itemId) {
  if (marketDashboardItemId) marketDashboardItemId.value = String(itemId)
  showMarketWorkspacePanel("dashboard")
  runMarketDashboard(itemId)
}

function renderMarketBrowseResults(result) {
  if (!marketBrowseResults || !marketBrowseEmpty || !marketBrowseStatus) return
  marketBrowseResults.innerHTML = ""
  const rows = Array.isArray(result?.rows) ? [...result.rows] : []
  rows.sort((left, right) => {
    const leftValue = left[marketBrowseSort.key]
    const rightValue = right[marketBrowseSort.key]
    const comparison =
      typeof leftValue === "number" && typeof rightValue === "number"
        ? leftValue - rightValue
        : String(leftValue || "").localeCompare(String(rightValue || ""))
    return marketBrowseSort.direction === "asc" ? comparison : -comparison
  })
  marketBrowseEmpty.style.display = rows.length ? "none" : "block"
  marketBrowseEmpty.textContent = rows.length
    ? ""
    : "No current auctions match these filters."
  for (const item of rows) {
    const row = document.createElement("tr")
    const nameCell = document.createElement("td")
    const name = document.createElement("a")
    name.className = "market-item-link"
    name.textContent = resolvedMarketItemName(item)
    name.href = wowheadItemUrl(item.itemId)
    name.target = "_blank"
    name.rel = "noopener noreferrer"
    const dashboardButton = document.createElement("button")
    dashboardButton.type = "button"
    dashboardButton.className = "market-inline-action"
    dashboardButton.textContent = "Dashboard"
    dashboardButton.addEventListener("click", () =>
      openMarketDashboardForItem(item.itemId)
    )
    const id = document.createElement("span")
    id.className = "market-cell-detail"
    id.textContent = `Item ID ${item.itemId}`
    nameCell.append(name, id, dashboardButton)
    row.appendChild(nameCell)
    const values = [
      item.className || "Unknown",
      item.subclassName || "Unknown",
      Number(item.realmCount || 0).toLocaleString(),
      formatMarketCopper(item.low),
      formatMarketCopper(item.mean),
      formatMarketCopper(item.median),
      formatMarketCopper(item.high),
      marketRealmNames(item.bestRealm),
    ]
    for (const value of values) appendMarketCell(row, value)
    marketBrowseResults.appendChild(row)
  }
  const coverage = result?.catalogCoverage || {}
  marketBrowseStatus.textContent = `${Number(
    result?.totalMatches || 0
  ).toLocaleString()} matching items across ${Number(
    result?.scannedRealms || 0
  ).toLocaleString()} connected realms. ${Number(
    coverage.classified || 0
  ).toLocaleString()} of ${Number(
    coverage.total || 0
  ).toLocaleString()} current items have WoW type information.`
}

const AH_VIEW_STORAGE_KEY = "aaa.auctionHouseView.v2"
const LEGACY_AH_VIEW_STORAGE_KEY = "aaa.auctionHouseView.v1"
const AH_MODE_TITLES = {
  all: "Full Auction House",
  market: "Market Deals",
  vendor: "Vendoring",
}

const AH_MODE_FILTER_COPY = {
  all: {
    title: "Filter Auction House",
    subtitle: "Raw auction filters are combined.",
    advanced: "Item-level filters",
  },
  market: {
    title: "Filter Market Deals",
    subtitle: "Market filters and selected shopping lists are combined.",
    advanced: "Market and item-level filters",
  },
  vendor: {
    title: "Filter Vendoring",
    subtitle: "Vendor filters are saved independently.",
    advanced: "Vendor and item-level filters",
  },
}

function ahGoldToCopper(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number * 10000) : 0
}

function selectedAhListIds() {
  return Array.from(
    ahListCheckboxes?.querySelectorAll("[data-ah-list-id]:checked") || []
  ).map((input) => input.dataset.ahListId)
}

function ahViewStorageKey(mode = ahMode) {
  return `${AH_VIEW_STORAGE_KEY}.${mode}`
}

function defaultAhSort(mode = ahMode) {
  if (mode === "vendor") return { key: "vendorProfit", direction: "desc" }
  if (mode === "market") {
    return { key: "estimatedProfit", direction: "desc" }
  }
  return { key: "buyout", direction: "asc" }
}

function readAhSavedView(mode = ahMode) {
  try {
    const stored = localStorage.getItem(ahViewStorageKey(mode))
    const legacy =
      mode === "all" ? localStorage.getItem(LEGACY_AH_VIEW_STORAGE_KEY) : null
    return JSON.parse(stored || legacy || "{}")
  } catch {
    return {}
  }
}

function ahViewInputs() {
  return {
    query: ahQuery,
    connectedRealmId: ahRealm,
    classId: ahClass,
    subclassId: ahSubclass,
    minQuantity: ahMinQuantity,
    minBuyout: ahMinBuyout,
    maxBuyout: ahMaxBuyout,
    minDiscount: ahMinDiscount,
    minProfit: ahMinProfit,
    minSaleRate: ahMinSaleRate,
    minVendorProfit: ahMinVendorProfit,
    minItemLevel: ahMinIlvl,
    maxItemLevel: ahMaxIlvl,
    limit: ahLimit,
  }
}

function saveAhView(mode = ahMode) {
  const values = {}
  for (const [key, element] of Object.entries(ahViewInputs())) {
    values[key] = element?.dataset?.pendingValue || element?.value || ""
  }
  localStorage.setItem(
    ahViewStorageKey(mode),
    JSON.stringify({
      values,
      selectedListIds: mode === "market" ? selectedAhListIds() : [],
      sort: ahSort,
    })
  )
}

function clearAhViewInputs() {
  for (const [key, input] of Object.entries(ahViewInputs())) {
    if (!input) continue
    input.value = key === "limit" ? "500" : ""
    delete input.dataset.pendingValue
  }
  ahListCheckboxes?.querySelectorAll("[data-ah-list-id]").forEach((input) => {
    input.checked = false
  })
}

function restoreAhView(mode = ahMode) {
  clearAhViewInputs()
  const saved = readAhSavedView(mode)
  for (const [key, value] of Object.entries(saved.values || {})) {
    const element = ahViewInputs()[key]
    if (!element) continue
    const restored = String(value ?? "")
    element.value = restored
    if (
      restored &&
      element instanceof HTMLSelectElement &&
      element.value !== restored
    ) {
      element.dataset.pendingValue = restored
    }
  }
  ahSort = defaultAhSort(mode)
  if (saved.sort?.key) {
    ahSort = {
      key: String(saved.sort.key),
      direction: saved.sort.direction === "desc" ? "desc" : "asc",
    }
  }
  populateAhSubtypes()
  const selected = new Set(
    mode === "market" ? (saved.selectedListIds || []).map(String) : []
  )
  ahListCheckboxes?.querySelectorAll("[data-ah-list-id]").forEach((input) => {
    input.checked = selected.has(input.dataset.ahListId)
  })
}

function syncAhModeUi() {
  const copy = AH_MODE_FILTER_COPY[ahMode] || AH_MODE_FILTER_COPY.all
  if (ahFilterTitle) ahFilterTitle.textContent = copy.title
  if (ahFilterSubtitle) ahFilterSubtitle.textContent = copy.subtitle
  if (ahAdvancedLabel) ahAdvancedLabel.textContent = copy.advanced
  for (const field of document.querySelectorAll("[data-ah-filter-field]")) {
    const scope = field.dataset.ahFilterField
    field.hidden = scope !== "common" && scope !== ahMode
  }
  if (ahOpenLists) ahOpenLists.hidden = ahMode !== "market"
  if (ahManageRules) ahManageRules.hidden = ahMode !== "market"
  ahModeButtons.forEach((button) =>
    button.classList.toggle("active", button.dataset.ahMode === ahMode)
  )
  if (ahResultTitle) ahResultTitle.textContent = AH_MODE_TITLES[ahMode]
  renderAhActiveFilters()
}

function populateAhRealms() {
  if (!ahRealm) return
  const selected = ahRealm.value
  ahRealm.replaceChildren()
  const all = document.createElement("option")
  all.value = ""
  all.textContent = "All saved realms"
  ahRealm.appendChild(all)
  const region = state.megaData?.WOW_REGION || "EU"
  const grouped = new Map()
  for (const [realmName, connectedRealmId] of Object.entries(
    state.realmLists?.[region] || {}
  )) {
    const key = String(connectedRealmId)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(realmName)
  }
  const commodity = document.createElement("option")
  commodity.value = region === "NA" ? "-1" : "-2"
  commodity.textContent = `${region} Commodities`
  ahRealm.appendChild(commodity)
  for (const [id, names] of Array.from(grouped.entries()).sort((left, right) =>
    left[1][0].localeCompare(right[1][0])
  )) {
    const option = document.createElement("option")
    option.value = id
    option.textContent = names.sort().join(", ")
    ahRealm.appendChild(option)
  }
  if (Array.from(ahRealm.options).some((option) => option.value === selected)) {
    ahRealm.value = selected
  }
}

function populateAhTypes(filters = ahData?.filters || []) {
  if (!ahClass) return
  const selected = ahClass.dataset.pendingValue || ahClass.value
  ahClass.replaceChildren()
  const all = document.createElement("option")
  all.value = ""
  all.textContent = "All item types"
  ahClass.appendChild(all)
  for (const itemClass of filters) {
    const option = document.createElement("option")
    option.value = String(itemClass.id)
    option.textContent = itemClass.name
    ahClass.appendChild(option)
  }
  if (filters.some((itemClass) => String(itemClass.id) === selected)) {
    ahClass.value = selected
    delete ahClass.dataset.pendingValue
  }
  populateAhSubtypes(filters)
}

function populateAhSubtypes(filters = ahData?.filters || []) {
  if (!ahSubclass) return
  const selected = ahSubclass.dataset.pendingValue || ahSubclass.value
  ahSubclass.replaceChildren()
  const all = document.createElement("option")
  all.value = ""
  all.textContent = "All subtypes"
  ahSubclass.appendChild(all)
  const itemClass = filters.find(
    (entry) => String(entry.id) === String(ahClass?.value || "")
  )
  for (const subclass of itemClass?.subtypes || []) {
    const option = document.createElement("option")
    option.value = String(subclass.id)
    option.textContent = subclass.name
    ahSubclass.appendChild(option)
  }
  ahSubclass.disabled = !itemClass
  if (
    itemClass?.subtypes?.some(
      (subclass) => String(subclass.id) === String(selected)
    )
  ) {
    ahSubclass.value = selected
    delete ahSubclass.dataset.pendingValue
  }
}

function renderAhListChoices() {
  if (!ahListCheckboxes) return
  const selected = new Set(selectedAhListIds())
  ahListCheckboxes.replaceChildren()
  const lists = state.shoppingLists?.lists || []
  if (!lists.length) {
    const empty = document.createElement("span")
    empty.className = "muted tiny"
    empty.textContent = "Create a shopping list to filter specific items."
    ahListCheckboxes.appendChild(empty)
    return
  }
  for (const list of lists) {
    const label = document.createElement("label")
    label.className = "ah-list-choice"
    const input = document.createElement("input")
    input.type = "checkbox"
    input.dataset.ahListId = list.id
    input.checked = selected.has(list.id)
    const text = document.createElement("span")
    text.textContent = `${list.name} (${list.rules.length})`
    label.append(input, text)
    ahListCheckboxes.appendChild(label)
  }
}

function ahFilterPayload() {
  const filters = {
    query: ahQuery?.value || "",
    connectedRealmId: ahRealm?.value || null,
    classId: ahClass?.dataset?.pendingValue || ahClass?.value || null,
    subclassId: ahSubclass?.dataset?.pendingValue || ahSubclass?.value || null,
    minQuantity: ahMinQuantity?.value || 0,
    minBuyoutCopper: ahGoldToCopper(ahMinBuyout?.value),
    maxBuyoutCopper: ahGoldToCopper(ahMaxBuyout?.value),
    minItemLevel: ahMinIlvl?.value || 0,
    maxItemLevel: ahMaxIlvl?.value || 0,
  }
  if (ahMode === "market") {
    filters.minDiscountPercent = ahMinDiscount?.value || 0
    filters.minProfitCopper = ahGoldToCopper(ahMinProfit?.value)
    filters.minSaleRate = Math.max(0, Number(ahMinSaleRate?.value || 0)) / 100
  }
  if (ahMode === "vendor") {
    filters.minVendorProfitCopper = ahGoldToCopper(ahMinVendorProfit?.value)
  }
  return filters
}

function renderAhActiveFilters() {
  if (!ahActiveFilters) return
  ahActiveFilters.replaceChildren()
  const chips = []
  const textValues = [
    [ahQuery?.value, `Search: ${ahQuery?.value}`],
    [
      ahRealm?.value,
      `Realm: ${ahRealm?.selectedOptions?.[0]?.textContent || ""}`,
    ],
    [
      ahClass?.value,
      `Type: ${ahClass?.selectedOptions?.[0]?.textContent || ""}`,
    ],
    [
      ahSubclass?.value,
      `Subtype: ${ahSubclass?.selectedOptions?.[0]?.textContent || ""}`,
    ],
    [ahMinQuantity?.value, `Quantity ≥ ${ahMinQuantity?.value}`],
    [ahMinBuyout?.value, `Buyout ≥ ${ahMinBuyout?.value}g`],
    [ahMaxBuyout?.value, `Buyout ≤ ${ahMaxBuyout?.value}g`],
    [ahMinIlvl?.value, `Item level ≥ ${ahMinIlvl?.value}`],
    [ahMaxIlvl?.value, `Item level ≤ ${ahMaxIlvl?.value}`],
  ]
  if (ahMode === "market") {
    textValues.push(
      [ahMinDiscount?.value, `Discount ≥ ${ahMinDiscount?.value}%`],
      [ahMinProfit?.value, `Market profit ≥ ${ahMinProfit?.value}g`],
      [ahMinSaleRate?.value, `Sale rate ≥ ${ahMinSaleRate?.value}%`]
    )
  }
  if (ahMode === "vendor") {
    textValues.push([
      ahMinVendorProfit?.value,
      `Vendor profit ≥ ${ahMinVendorProfit?.value}g`,
    ])
  }
  for (const [enabled, label] of textValues) {
    if (String(enabled || "").trim()) chips.push(label)
  }
  const filterCount = chips.length
  const selected = new Set(ahMode === "market" ? selectedAhListIds() : [])
  for (const list of state.shoppingLists?.lists || []) {
    if (selected.has(list.id)) chips.push(`List: ${list.name}`)
  }
  for (const label of chips) {
    const chip = document.createElement("span")
    chip.className = "ah-filter-chip"
    chip.textContent = label
    ahActiveFilters.appendChild(chip)
  }
  ahActiveFilters.hidden = chips.length === 0
  if (ahFilterCount) {
    ahFilterCount.textContent = String(filterCount)
    ahFilterCount.hidden = filterCount === 0
  }
  if (ahListCount) {
    ahListCount.textContent = String(selected.size)
    ahListCount.hidden = selected.size === 0
  }
}

function closeAhDrawers() {
  for (const drawer of [
    ahFilterDrawer,
    ahListSelector,
    ahListManager,
    ahRulesDrawer,
  ]) {
    if (drawer) drawer.hidden = true
  }
  if (ahDrawerBackdrop) ahDrawerBackdrop.hidden = true
  document.body.classList.remove("ah-drawer-open")
  for (const trigger of [
    ahOpenFilters,
    ahOpenLists,
    ahManageLists,
    ahManageRules,
  ]) {
    trigger?.setAttribute("aria-expanded", "false")
  }
}

function openAhDrawer(drawer, trigger) {
  closeAhDrawers()
  if (!drawer) return
  drawer.hidden = false
  if (ahDrawerBackdrop) ahDrawerBackdrop.hidden = false
  document.body.classList.add("ah-drawer-open")
  trigger?.setAttribute("aria-expanded", "true")
  drawer.querySelector('input:not([type="hidden"]), select, button')?.focus()
}

function setAhBusy(busy) {
  ahRunning = busy
  if (ahApply) ahApply.disabled = busy
  if (ahRefresh) ahRefresh.disabled = busy
  for (const button of ahModeButtons) button.disabled = busy
}

function ahResultColumns() {
  if (ahMode === "vendor") {
    return [
      {
        key: "itemName",
        label: "Item Name",
        display: (row) =>
          marketCell(
            row.itemName,
            marketRealmNames(row.realmNames),
            wowheadItemUrl(row.itemId)
          ),
      },
      {
        key: "buyout",
        label: "Buy Out",
        display: (row) => marketCell(formatMarketCopper(row.buyout)),
      },
      {
        key: "vendorValue",
        label: "Vendor Buy",
        display: (row) => marketCell(formatMarketCopper(row.vendorValue)),
      },
      {
        key: "quantity",
        label: "QTY",
        defaultDirection: "desc",
        display: (row) => marketCell(Number(row.quantity).toLocaleString()),
      },
      {
        key: "vendorProfit",
        label: "Profit",
        display: (row) => marketCell(formatMarketCopper(row.vendorProfit)),
      },
    ]
  }

  const columns = [
    {
      key: "itemName",
      label: "Item",
      display: (row) =>
        marketCell(
          row.itemName,
          row.petSpeciesId
            ? `Pet species ${row.petSpeciesId}`
            : `Item ID ${row.itemId}`,
          wowheadItemUrl(row.itemId)
        ),
    },
    {
      key: "connectedRealmId",
      label: "Realm",
      display: (row) => marketCell(marketRealmNames(row.realmNames)),
    },
    {
      key: "className",
      label: "Type / Subtype",
      display: (row) =>
        marketCell(
          row.className || "Unclassified",
          row.subclassName || "No subtype"
        ),
    },
    {
      key: "itemLevel",
      label: "iLvl",
      display: (row) => marketCell(row.itemLevel || "Base"),
    },
    {
      key: "buyout",
      label: "Buyout / item",
      display: (row) =>
        marketCell(
          formatMarketCopper(row.buyout),
          `Low: ${formatMarketCopper(
            row.currentLow
          )}\nMean: ${formatMarketCopper(
            row.currentMean
          )}\nMedian: ${formatMarketCopper(
            row.currentMedian
          )}\nHigh: ${formatMarketCopper(row.currentHigh)}`
        ),
    },
    {
      key: "quantity",
      label: "QTY",
      defaultDirection: "desc",
      display: (row) =>
        marketCell(
          Number(row.quantity).toLocaleString(),
          `${Number(row.lotCount).toLocaleString()} auction lot${
            Number(row.lotCount) === 1 ? "" : "s"
          }`
        ),
    },
  ]

  if (ahMode === "market") {
    columns.push(
      {
        key: "marketValue",
        label: "TSM value",
        display: (row) =>
          marketCell(
            formatMarketCopper(row.marketValue),
            row.marketValue
              ? `Best saved sell realm: ${marketRealmNames(row.sellRealmNames)}`
              : "No TSM market value"
          ),
      },
      {
        key: "discountPercent",
        label: "Discount",
        display: (row) =>
          marketCell(
            row.marketValue ? `${Number(row.discountPercent).toFixed(1)}%` : "—"
          ),
      },
      {
        key: "estimatedProfit",
        label: "Market profit",
        display: (row) =>
          marketCell(
            row.marketValue ? formatMarketCopper(row.estimatedProfit) : "—"
          ),
      },
      {
        key: "saleRate",
        label: "TSM sale rate",
        display: (row) =>
          marketCell(
            row.saleRate ? formatMarketPercent(row.saleRate) : "—",
            row.soldPerDay ? `${row.soldPerDay} sold/day regionally` : ""
          ),
      }
    )
  }
  columns.push(
    {
      key: "firstSeenAt",
      label: "Auction age",
      display: (row) => marketAgeCell(row.firstSeenAt, "Not tracked yet"),
    },
    {
      key: "pulledAt",
      label: "Data age",
      display: (row) => marketAgeCell(row.pulledAt),
    }
  )
  return columns
}

function renderAuctionHouseResults() {
  if (!ahResultsHead || !ahResultsBody || !ahResultsEmpty) return
  const rows = ahData?.rows || []
  const columns = ahResultColumns()
  ahResultsHead.replaceChildren()
  const headerRow = document.createElement("tr")
  for (const column of columns) {
    const th = document.createElement("th")
    const button = document.createElement("button")
    button.type = "button"
    button.className = "market-sort-button"
    button.textContent =
      column.label +
      (ahSort.key === column.key
        ? ahSort.direction === "asc"
          ? " ▲"
          : " ▼"
        : "")
    button.addEventListener("click", () => {
      ahSort = {
        key: column.key,
        direction:
          ahSort.key === column.key
            ? ahSort.direction === "asc"
              ? "desc"
              : "asc"
            : column.defaultDirection || "asc",
      }
      runAuctionHouseQuery()
    })
    th.appendChild(button)
    headerRow.appendChild(th)
  }
  ahResultsHead.appendChild(headerRow)
  ahResultsBody.replaceChildren()
  for (const item of rows) {
    const row = document.createElement("tr")
    for (const column of columns) {
      const value = column.display(item)
      appendMarketCell(row, value.main, value.detail, value.href)
    }
    ahResultsBody.appendChild(row)
  }
  ahResultsEmpty.hidden = rows.length > 0
}

async function runAuctionHouseQuery() {
  if (!ahStatus || ahRunning) return
  setAhBusy(true)
  saveAhView()
  renderAhActiveFilters()
  ahStatus.textContent = "Filtering current auction data…"
  try {
    const region = state.megaData?.WOW_REGION || "EU"
    const result = await window.aaa.queryAuctionHouse({
      region,
      logic: ahMode,
      selectedListIds: ahMode === "market" ? selectedAhListIds() : [],
      filters: ahFilterPayload(),
      sort: ahSort,
      limit: Number(ahLimit?.value || 500),
    })
    if (result?.error) throw new Error(result.error)
    ahData = result
    populateAhTypes(result.filters)
    renderAuctionHouseResults()
    const shown = result.rows?.length || 0
    ahStatus.textContent = `${Number(
      result.totalMatches || 0
    ).toLocaleString()} matches · showing ${shown.toLocaleString()} · ${Number(
      result.scannedAuctions || 0
    ).toLocaleString()} auctions checked across ${
      result.scannedSources
    } data sources`
    window.aaa
      .captureMarketMetrics({
        region,
        itemIds: Array.from(
          new Set((result.rows || []).map((row) => row.itemId))
        ),
      })
      .catch(() => {})
  } catch (error) {
    ahStatus.textContent = `Could not load auctions: ${error.message || error}`
  } finally {
    setAhBusy(false)
  }
}

function shoppingListById(id = activeShoppingListId) {
  return (state.shoppingLists?.lists || []).find((list) => list.id === id)
}

function shoppingRuleName(rule) {
  if (rule.name) return rule.name
  return rule.kind === "pet"
    ? petNameMap[String(rule.petSpeciesId)] || `Pet ${rule.petSpeciesId}`
    : itemNameMap[String(rule.itemId)] || `Item ${rule.itemId}`
}

function showShoppingListPanel(panel = "items") {
  activeShoppingListPanel = ["items", "add", "import"].includes(panel)
    ? panel
    : "items"
  for (const button of ahListEditorTabs) {
    button.classList.toggle(
      "active",
      button.dataset.ahListEditorTab === activeShoppingListPanel
    )
  }
  for (const content of ahListEditorPanels) {
    content.hidden =
      content.dataset.ahListEditorPanel !== activeShoppingListPanel
  }
}

function uniqueShoppingListName(name) {
  const base = String(name || "Imported Shopping List").trim()
  const existing = new Set(
    (state.shoppingLists?.lists || []).map((list) => list.name.toLowerCase())
  )
  if (!existing.has(base.toLowerCase())) return base
  let suffix = 2
  while (existing.has(`${base} ${suffix}`.toLowerCase())) suffix += 1
  return `${base} ${suffix}`
}

function importedRuleKey(rule) {
  return rule.kind === "pet"
    ? `pet:${Number(rule.petSpeciesId)}`
    : `item:${Number(rule.itemId)}`
}

function resolveImportedShoppingEntries(groups, itemNames, petNames) {
  const itemByName = new Map()
  const petByName = new Map()
  const itemById = new Map()
  const petById = new Map()
  for (const row of itemNames || []) {
    if (row?.itemID && row?.itemName) {
      itemByName.set(String(row.itemName).trim().toLowerCase(), row)
      itemById.set(Number(row.itemID), row)
    }
  }
  for (const row of petNames || []) {
    if (row?.itemID && row?.itemName) {
      petByName.set(String(row.itemName).trim().toLowerCase(), row)
      petById.set(Number(row.itemID), row)
    }
  }

  let skipped = 0
  const resolvedGroups = (groups || []).map((group) => {
    const entries = []
    for (const raw of group.entries || []) {
      const lookupByName = raw.kind === "pet" ? petByName : itemByName
      const lookupById = raw.kind === "pet" ? petById : itemById
      const suppliedId = Number(
        raw.kind === "pet" ? raw.petSpeciesId : raw.itemId
      )
      const match = suppliedId
        ? lookupById.get(suppliedId)
        : lookupByName.get(
            String(raw.name || "")
              .trim()
              .toLowerCase()
          )
      const id = suppliedId || Number(match?.itemID || 0)
      if (!id) {
        skipped += 1
        continue
      }
      entries.push({
        kind: raw.kind === "pet" ? "pet" : "item",
        itemId: raw.kind === "pet" ? 0 : id,
        petSpeciesId: raw.kind === "pet" ? id : 0,
        name: String(raw.name || match?.itemName || "").trim(),
      })
    }
    return { name: group.name, entries }
  })
  return { groups: resolvedGroups, skipped }
}

function mergeImportedShoppingRules(list, entries, maxBuyoutCopper) {
  const existing = new Map(
    list.rules.map((rule) => [importedRuleKey(rule), rule])
  )
  let added = 0
  let duplicates = 0
  for (const entry of entries) {
    const key = importedRuleKey(entry)
    const current = existing.get(key)
    if (current) {
      duplicates += 1
      if (entry.name && !current.name) current.name = entry.name
      if (maxBuyoutCopper > 0) current.maxBuyoutCopper = maxBuyoutCopper
      continue
    }
    const rule = {
      id: newAhId("rule", entry.name || key),
      kind: entry.kind,
      itemId: entry.itemId,
      petSpeciesId: entry.petSpeciesId,
      name: entry.name,
      maxBuyoutCopper,
      minItemLevel: 0,
      maxItemLevel: 0,
      minQuality: -1,
    }
    list.rules.push(rule)
    existing.set(key, rule)
    added += 1
  }
  list.updatedAt = new Date().toISOString()
  return { added, duplicates }
}

async function importShoppingListGroup() {
  if (!ahImportStatus || !ahImportText) return
  const active = shoppingListById()
  if (!active && ahImportDestination?.value !== "new") {
    throw new Error("Choose a shopping list before importing into it.")
  }
  ahImportStatus.textContent = "Reading pasted group…"
  const parsed = await window.aaa.parseShoppingListImport({
    text: ahImportText.value,
    source: ahImportSource?.value || "auto",
  })
  const needsItemNames = parsed.groups.some((group) =>
    group.entries.some((entry) => entry.kind !== "pet" && !entry.name)
  )
  const needsPetNames = parsed.groups.some((group) =>
    group.entries.some((entry) => entry.kind === "pet" && !entry.name)
  )
  const [itemNames, petNames] = await Promise.all([
    needsItemNames ? fetchItemNames() : Promise.resolve(itemSearchCache || []),
    needsPetNames ? fetchPetNames() : Promise.resolve(petSearchCache || []),
  ])
  const resolved = resolveImportedShoppingEntries(
    parsed.groups,
    itemNames,
    petNames
  )
  const maxBuyoutCopper = ahGoldToCopper(ahImportPrice?.value)
  let added = 0
  let duplicates = 0
  let created = 0

  if (ahImportDestination?.value === "new") {
    for (const group of resolved.groups) {
      if (!group.entries.length) continue
      const now = new Date().toISOString()
      const name = uniqueShoppingListName(group.name)
      const list = {
        id: newAhId("list", name),
        name,
        rules: [],
        createdAt: now,
        updatedAt: now,
      }
      state.shoppingLists.lists.push(list)
      const result = mergeImportedShoppingRules(
        list,
        group.entries,
        maxBuyoutCopper
      )
      added += result.added
      duplicates += result.duplicates
      created += 1
      activeShoppingListId = list.id
    }
  } else {
    const result = mergeImportedShoppingRules(
      active,
      resolved.groups.flatMap((group) => group.entries),
      maxBuyoutCopper
    )
    added = result.added
    duplicates = result.duplicates
  }

  if (!added && !duplicates) {
    throw new Error(
      "No exact items could be resolved. Try item IDs or exact item names."
    )
  }
  await saveShoppingLists()
  ahImportText.value = ""
  ahImportStatus.textContent = `Imported ${added.toLocaleString()} item${
    added === 1 ? "" : "s"
  }${
    created
      ? ` into ${created.toLocaleString()} new list${created === 1 ? "" : "s"}`
      : ""
  } · ${duplicates.toLocaleString()} duplicate${
    duplicates === 1 ? "" : "s"
  } merged · ${resolved.skipped.toLocaleString()} unresolved`
  showToast(
    `Imported ${added.toLocaleString()} shopping-list items.`,
    "success"
  )
  showShoppingListPanel("items")
}

function renderShoppingListManager() {
  if (!ahManagerListButtons || !ahRules) return
  const lists = state.shoppingLists?.lists || []
  if (!shoppingListById() && lists.length) activeShoppingListId = lists[0].id
  ahManagerListButtons.replaceChildren()
  for (const list of lists) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "ah-manager-list"
    button.classList.toggle("active", list.id === activeShoppingListId)
    button.textContent = `${list.name} (${list.rules.length})`
    button.addEventListener("click", () => {
      activeShoppingListId = list.id
      activeShoppingListPanel = "items"
      renderShoppingListManager()
    })
    ahManagerListButtons.appendChild(button)
  }
  const active = shoppingListById()
  ahListEditor.hidden = !active
  ahListEditorEmpty.hidden = Boolean(active)
  if (!active) return
  showShoppingListPanel(activeShoppingListPanel)
  ahEditListName.value = active.name
  const search = String(ahRuleSearch?.value || "")
    .trim()
    .toLowerCase()
  const matches = active.rules.filter((rule) =>
    `${shoppingRuleName(rule)} ${rule.itemId || rule.petSpeciesId}`
      .toLowerCase()
      .includes(search)
  )
  ahRuleSummary.textContent = `${active.rules.length.toLocaleString()} total item${
    active.rules.length === 1 ? "" : "s"
  }${matches.length > 200 ? " · showing first 200 matches" : ""}`
  ahRules.replaceChildren()
  for (const rule of matches.slice(0, 200)) {
    const card = document.createElement("div")
    card.className = "ah-rule-row"
    const content = document.createElement("div")
    const name = document.createElement("strong")
    name.textContent = shoppingRuleName(rule)
    const detail = document.createElement("small")
    detail.textContent = `${rule.kind === "pet" ? "Pet species" : "Item"} ${
      rule.itemId || rule.petSpeciesId
    } · Max ${formatMarketCopper(rule.maxBuyoutCopper)}`
    content.append(name, detail)
    const remove = document.createElement("button")
    remove.type = "button"
    remove.className = "danger compact"
    remove.textContent = "Remove"
    remove.addEventListener("click", async () => {
      active.rules = active.rules.filter((entry) => entry.id !== rule.id)
      active.updatedAt = new Date().toISOString()
      await saveShoppingLists()
    })
    card.append(content, remove)
    ahRules.appendChild(card)
  }
}

async function saveShoppingLists() {
  try {
    state.shoppingLists = await window.aaa.saveShoppingLists(
      state.shoppingLists
    )
    renderAhListChoices()
    renderShoppingListManager()
    saveAhView()
  } catch (error) {
    showToast(
      `Could not save shopping lists: ${error.message || error}`,
      "error"
    )
  }
}

function newAhId(prefix, name = "") {
  const slug = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return `${prefix}-${slug || "entry"}-${Date.now().toString(36)}`
}

async function resolveShoppingRuleTarget(kind, raw) {
  const value = String(raw || "").trim()
  if (/^\d+$/.test(value)) {
    const id = Number(value)
    return {
      id,
      name:
        kind === "pet"
          ? petNameMap[String(id)] || ""
          : itemNameMap[String(id)] || "",
    }
  }
  const cache = kind === "pet" ? await fetchPetNames() : await fetchItemNames()
  const exact = (cache || []).find(
    (row) => String(row.itemName || "").toLowerCase() === value.toLowerCase()
  )
  const partial = (cache || []).filter((row) =>
    String(row.itemName || "")
      .toLowerCase()
      .includes(value.toLowerCase())
  )
  const match = exact || (partial.length === 1 ? partial[0] : null)
  return match
    ? { id: Number(match.itemID), name: String(match.itemName || "") }
    : null
}

function setupAuctionHouseEvents() {
  if (ahInitialized) return
  ahInitialized = true
  ahFilterForm?.addEventListener("submit", (event) => {
    event.preventDefault()
    closeAhDrawers()
    runAuctionHouseQuery()
  })
  ahQuery?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    runAuctionHouseQuery()
  })
  ahRefresh?.addEventListener("click", runAuctionHouseQuery)
  ahClass?.addEventListener("change", () => {
    delete ahClass.dataset.pendingValue
    delete ahSubclass.dataset.pendingValue
    populateAhSubtypes()
  })
  for (const button of ahModeButtons) {
    button.addEventListener("click", () => {
      if (button.dataset.ahMode === ahMode) return
      saveAhView(ahMode)
      closeAhDrawers()
      ahMode = button.dataset.ahMode || "all"
      restoreAhView(ahMode)
      syncAhModeUi()
      runAuctionHouseQuery()
    })
  }
  ahReset?.addEventListener("click", () => {
    localStorage.removeItem(ahViewStorageKey(ahMode))
    if (ahMode === "all") localStorage.removeItem(LEGACY_AH_VIEW_STORAGE_KEY)
    clearAhViewInputs()
    ahSort = defaultAhSort(ahMode)
    populateAhSubtypes()
    syncAhModeUi()
    closeAhDrawers()
    runAuctionHouseQuery()
  })
  ahOpenFilters?.addEventListener("click", () => {
    openAhDrawer(ahFilterDrawer, ahOpenFilters)
  })
  ahOpenLists?.addEventListener("click", () => {
    openAhDrawer(ahListSelector, ahOpenLists)
    ahListCheckboxes?.querySelector("input")?.focus()
  })
  ahCloseFilters?.addEventListener("click", closeAhDrawers)
  ahCloseListSelector?.addEventListener("click", closeAhDrawers)
  ahListCheckboxes?.addEventListener("change", () => {
    saveAhView()
    renderAhActiveFilters()
  })
  ahSelectAllLists?.addEventListener("click", () => {
    ahListCheckboxes?.querySelectorAll("[data-ah-list-id]").forEach((input) => {
      input.checked = true
    })
    saveAhView()
    renderAhActiveFilters()
  })
  ahClearAllLists?.addEventListener("click", () => {
    ahListCheckboxes?.querySelectorAll("[data-ah-list-id]").forEach((input) => {
      input.checked = false
    })
    saveAhView()
    renderAhActiveFilters()
  })
  ahApplyLists?.addEventListener("click", () => {
    closeAhDrawers()
    runAuctionHouseQuery()
  })
  ahManageLists?.addEventListener("click", () => {
    openAhDrawer(ahListManager, ahManageLists)
    renderShoppingListManager()
    fetchItemNames().then(renderShoppingListManager)
  })
  ahCloseLists?.addEventListener("click", closeAhDrawers)
  ahManageRules?.addEventListener("click", () => {
    openAhDrawer(ahRulesDrawer, ahManageRules)
  })
  ahCloseRules?.addEventListener("click", closeAhDrawers)
  ahDrawerBackdrop?.addEventListener("click", closeAhDrawers)
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      document.body.classList.contains("ah-drawer-open")
    ) {
      closeAhDrawers()
    }
  })
  ahCreateListForm?.addEventListener("submit", async (event) => {
    event.preventDefault()
    const name = String(ahNewListName?.value || "").trim()
    if (!name) return
    const now = new Date().toISOString()
    const list = {
      id: newAhId("list", name),
      name,
      rules: [],
      createdAt: now,
      updatedAt: now,
    }
    state.shoppingLists.lists.push(list)
    activeShoppingListId = list.id
    activeShoppingListPanel = "items"
    ahNewListName.value = ""
    await saveShoppingLists()
  })
  ahRenameList?.addEventListener("click", async () => {
    const list = shoppingListById()
    const name = String(ahEditListName?.value || "").trim()
    if (!list || !name) return
    list.name = name
    list.updatedAt = new Date().toISOString()
    await saveShoppingLists()
  })
  ahDeleteList?.addEventListener("click", async () => {
    const list = shoppingListById()
    if (
      !list ||
      !confirm(
        `Delete shopping list “${list.name}”?\\n\\nIts items will be removed from this list only.`
      )
    ) {
      return
    }
    state.shoppingLists.lists = state.shoppingLists.lists.filter(
      (entry) => entry.id !== list.id
    )
    activeShoppingListId = state.shoppingLists.lists[0]?.id || ""
    activeShoppingListPanel = "items"
    await saveShoppingLists()
  })
  ahAddRuleForm?.addEventListener("submit", async (event) => {
    event.preventDefault()
    const list = shoppingListById()
    if (!list) return
    const kind = ahRuleKind?.value === "pet" ? "pet" : "item"
    const target = await resolveShoppingRuleTarget(kind, ahRuleTarget?.value)
    if (!target?.id) {
      showToast("Choose one exact item or enter its numeric ID.", "error")
      return
    }
    const existing = list.rules.find(
      (rule) =>
        rule.kind === kind &&
        Number(kind === "pet" ? rule.petSpeciesId : rule.itemId) === target.id
    )
    const values = {
      name: target.name,
      maxBuyoutCopper: ahGoldToCopper(ahRulePrice?.value),
    }
    if (existing) Object.assign(existing, values)
    else {
      list.rules.push({
        id: newAhId("rule", target.name || target.id),
        kind,
        itemId: kind === "item" ? target.id : 0,
        petSpeciesId: kind === "pet" ? target.id : 0,
        minItemLevel: 0,
        maxItemLevel: 0,
        minQuality: -1,
        ...values,
      })
    }
    list.updatedAt = new Date().toISOString()
    ahRuleTarget.value = ""
    ahRulePrice.value = ""
    await saveShoppingLists()
    showShoppingListPanel("items")
  })
  ahRuleTarget?.addEventListener("input", async () => {
    const cache =
      ahRuleKind?.value === "pet"
        ? await fetchPetNames()
        : await fetchItemNames()
    updateSuggestions(ahRuleTarget, ahRuleSuggestions, cache || [])
  })
  ahRuleKind?.addEventListener("change", () => {
    ahRuleTarget.value = ""
    ahRuleSuggestions.replaceChildren()
  })
  ahRuleSearch?.addEventListener("input", renderShoppingListManager)
  for (const button of ahListEditorTabs) {
    button.addEventListener("click", () => {
      showShoppingListPanel(button.dataset.ahListEditorTab)
      if (button.dataset.ahListEditorTab === "add") ahRuleTarget?.focus()
      if (button.dataset.ahListEditorTab === "import") ahImportText?.focus()
    })
  }
  ahImportGroupForm?.addEventListener("submit", async (event) => {
    event.preventDefault()
    const submit = ahImportGroupForm.querySelector('button[type="submit"]')
    if (submit) submit.disabled = true
    try {
      await importShoppingListGroup()
    } catch (error) {
      const message = `Import failed: ${error.message || error}`
      if (ahImportStatus) ahImportStatus.textContent = message
      showToast(message, "error", 5000)
    } finally {
      if (submit) submit.disabled = false
    }
  })
}

function initializeAuctionHouse() {
  if (!ahFilterForm) return
  setupAuctionHouseEvents()
  populateAhRealms()
  renderAhListChoices()
  restoreAhView()
  syncAhModeUi()
  renderAhActiveFilters()
  renderShoppingListManager()
}

async function runMarketBrowse() {
  if (!marketBrowseStatus) return
  marketBrowseStatus.textContent = "Searching current retained auction results…"
  try {
    const query = String(marketBrowseQuery?.value || "").trim()
    if (/^\d+$/.test(query)) {
      await window.aaa.refreshItemMetadata({
        region: state.megaData?.WOW_REGION || "EU",
        itemId: Number(query),
      })
    }
    const result = await window.aaa.browseCurrentMarket({
      region: state.megaData?.WOW_REGION || "EU",
      query,
      classId: marketItemClass?.value || null,
      subclassId: marketItemSubclass?.value || null,
      limit: Number(marketBrowseLimit?.value || 500),
    })
    if (result?.error) throw new Error(result.error)
    marketBrowseData = result
    populateMarketClassFilters(result.filters)
    renderMarketBrowseResults(result)
    window.aaa
      .captureMarketMetrics({
        region: state.megaData?.WOW_REGION || "EU",
        itemIds: (result.rows || []).map((item) => item.itemId),
      })
      .catch(() => {})
  } catch (error) {
    marketBrowseStatus.textContent = `Current-auction search failed: ${
      error.message || error
    }`
  }
}

async function refreshVisibleMarketTypes() {
  if (!marketBrowseData) await runMarketBrowse()
  const itemIds = (marketBrowseData?.rows || [])
    .filter((item) => item.classId == null)
    .map((item) => item.itemId)
    .slice(0, 100)
  if (!itemIds.length) {
    marketBrowseStatus.textContent =
      "Every visible item already has type information."
    return
  }
  marketRefreshTypes.disabled = true
  marketBrowseStatus.textContent = `Updating WoW type information for ${itemIds.length} visible items…`
  try {
    const result = await window.aaa.refreshItemMetadataBatch({
      region: state.megaData?.WOW_REGION || "EU",
      itemIds,
    })
    if (result?.error) throw new Error(result.error)
    await runMarketBrowse()
    const failed = Number(result.errors?.length || 0)
    if (failed) {
      marketBrowseStatus.textContent += ` Blizzard did not return metadata for ${failed} item(s).`
    }
  } catch (error) {
    marketBrowseStatus.textContent = `Item-type update failed: ${
      error.message || error
    }`
  } finally {
    marketRefreshTypes.disabled = false
  }
}

function appendInsightMessage(container, title, detail) {
  const entry = document.createElement("div")
  entry.className = "market-insight-entry"
  const strong = document.createElement("strong")
  strong.textContent = title
  const small = document.createElement("span")
  small.textContent = detail
  entry.append(strong, small)
  container.appendChild(entry)
}

function renderMarketDashboard(dashboard, insights) {
  if (
    !marketDashboardContent ||
    !marketDashboardWindows ||
    !marketDashboardRealms ||
    !marketDashboardWeekdays ||
    !marketSalesInsights
  ) {
    return
  }
  marketDashboardContent.hidden = false
  marketDashboardTitle.textContent = dashboard.itemName
  marketDashboardCategory.textContent =
    [dashboard.className, dashboard.subclassName]
      .filter((value) => value && value !== "Unknown")
      .join(" · ") || "Type not classified yet"
  marketDashboardWowhead.href = wowheadItemUrl(dashboard.itemId)
  marketDashboardWindows.innerHTML = ""
  for (const windowRow of dashboard.windows || []) {
    const row = document.createElement("tr")
    for (const value of [
      windowRow.label,
      windowRow.average == null
        ? "Collecting data"
        : formatMarketCopper(windowRow.average),
      windowRow.low == null ? "—" : formatMarketCopper(windowRow.low),
      windowRow.high == null ? "—" : formatMarketCopper(windowRow.high),
      Number(windowRow.samples || 0).toLocaleString(),
    ]) {
      appendMarketCell(row, value)
    }
    marketDashboardWindows.appendChild(row)
  }
  marketDashboardRealms.innerHTML = ""
  for (const realm of dashboard.realms || []) {
    const byLabel = Object.fromEntries(
      (realm.windows || []).map((entry) => [entry.label, entry])
    )
    const row = document.createElement("tr")
    const values = [
      marketRealmNames(realm.realmNames),
      byLabel["24 hours"]?.average == null
        ? "Collecting data"
        : formatMarketCopper(byLabel["24 hours"].average),
      byLabel["7 days"]?.average == null
        ? "—"
        : formatMarketCopper(byLabel["7 days"].average),
      byLabel["30 days"]?.average == null
        ? "—"
        : formatMarketCopper(byLabel["30 days"].average),
      byLabel["90 days"]?.average == null
        ? "—"
        : formatMarketCopper(byLabel["90 days"].average),
    ]
    for (const value of values) appendMarketCell(row, value)
    marketDashboardRealms.appendChild(row)
  }
  marketDashboardWeekdays.innerHTML = ""
  const weekdays = Array.isArray(dashboard.topWeekdays)
    ? dashboard.topWeekdays
    : []
  if (!weekdays.length) {
    appendInsightMessage(
      marketDashboardWeekdays,
      "Collecting sales signals",
      "AAA needs multiple hourly auction snapshots before it can infer likely sales by weekday."
    )
  } else {
    weekdays.forEach((entry, index) =>
      appendInsightMessage(
        marketDashboardWeekdays,
        `${index + 1}. ${entry.name}`,
        `${Number(entry.quantity || 0).toLocaleString()} units across ${Number(
          entry.likelySold || 0
        ).toLocaleString()} likely sales`
      )
    )
  }
  marketSalesInsights.innerHTML = ""
  const insightRows = Array.isArray(insights) ? insights.slice(0, 12) : []
  if (!insightRows.length) {
    appendInsightMessage(
      marketSalesInsights,
      "Collecting realm signals",
      "Type-level results appear after AAA compares multiple auction snapshots."
    )
  } else {
    for (const entry of insightRows) {
      appendInsightMessage(
        marketSalesInsights,
        `${marketRealmNames(entry.realmNames)} — ${entry.typeName}`,
        `${Number(entry.quantity || 0).toLocaleString()} likely units sold${
          entry.saleRate == null
            ? ""
            : ` · ${formatMarketPercent(entry.saleRate)} resolved-listing rate`
        }`
      )
    }
  }
}

async function runMarketDashboard(rawItemId = marketDashboardItemId?.value) {
  const itemId = Number(rawItemId)
  if (!Number.isSafeInteger(itemId) || itemId <= 0) {
    if (marketDashboardStatus) {
      marketDashboardStatus.textContent = "Enter a valid item ID."
    }
    return
  }
  marketDashboardStatus.textContent = "Updating this item's dashboard…"
  try {
    const region = state.megaData?.WOW_REGION || "EU"
    await window.aaa.refreshItemMetadata({ region, itemId })
    const [dashboard, insights] = await Promise.all([
      window.aaa.getMarketDashboard({ region, itemId }),
      window.aaa.getMarketSalesInsights({ region }),
    ])
    if (dashboard?.error) throw new Error(dashboard.error)
    if (insights?.error) throw new Error(insights.error)
    renderMarketDashboard(dashboard, insights)
    marketDashboardStatus.textContent = dashboard.firstSampleAt
      ? `Tracking since ${new Date(
          dashboard.firstSampleAt
        ).toLocaleString()}. Latest sample: ${new Date(
          dashboard.lastSampleAt
        ).toLocaleString()}.`
      : "This item is now tracked. Price windows will fill as fresh AH and TSM files arrive."
  } catch (error) {
    marketDashboardStatus.textContent = `Dashboard failed: ${
      error.message || error
    }`
  }
}

function parseScenarioOverrides(value) {
  const overrides = {}
  for (const rawLine of String(value || "").split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^(\d+)\s*=\s*(\d+(?:\.\d+)?)$/)
    if (!match) {
      throw new Error(`Invalid item override: "${line}". Use itemID=discount.`)
    }
    const discount = Number(match[2])
    if (discount < 0 || discount > 100) {
      throw new Error(`Discount must be between 0 and 100: "${line}".`)
    }
    overrides[match[1]] = discount
  }
  return overrides
}

function resetAlertScenarioForm() {
  alertScenarioForm?.reset()
  if (alertScenarioId) alertScenarioId.value = ""
  if (alertScenarioType) alertScenarioType.value = "market"
  if (alertScenarioDiscount) alertScenarioDiscount.value = "50"
  if (alertScenarioEnabled) alertScenarioEnabled.checked = true
  syncAlertScenarioFieldVisibility()
}

function syncAlertScenarioFieldVisibility() {
  const vendor = alertScenarioType?.value === "vendor"
  const marketFields = [
    alertScenarioDiscount,
    alertScenarioProfit,
    alertScenarioSaleRate,
    alertScenarioMaxBuyout,
    alertScenarioOverrides,
  ]
  const vendorFields = [alertScenarioVendorUnit, alertScenarioVendorRealm]
  for (const input of marketFields)
    input?.closest("label")?.toggleAttribute("hidden", vendor)
  for (const input of vendorFields)
    input?.closest("label")?.toggleAttribute("hidden", !vendor)
}

function editAlertScenario(scenario) {
  alertScenarioId.value = scenario.id
  alertScenarioName.value = scenario.name
  alertScenarioType.value = scenario.type
  alertScenarioDiscount.value = Number(scenario.minDiscountPercent || 0)
  alertScenarioProfit.value = Number(scenario.minProfitCopper || 0) / 10000
  alertScenarioSaleRate.value = Number(scenario.minSaleRate || 0) * 100
  alertScenarioMaxBuyout.value = Number(scenario.maxBuyoutCopper || 0) / 10000
  alertScenarioVendorUnit.value =
    Number(scenario.minVendorUnitProfitCopper || 0) / 10000
  alertScenarioVendorRealm.value =
    Number(scenario.minVendorRealmProfitCopper || 0) / 10000
  alertScenarioOverrides.value = Object.entries(
    scenario.itemDiscountOverrides || {}
  )
    .map(([itemId, discount]) => `${itemId}=${discount}`)
    .join("\n")
  alertScenarioEnabled.checked = scenario.enabled !== false
  syncAlertScenarioFieldVisibility()
  alertScenarioName.focus()
}

async function saveAlertScenarios(scenarios, message) {
  state.alertScenarios = await window.aaa.saveAlertScenarios(scenarios)
  renderAlertScenarios()
  if (alertScenarioStatus) alertScenarioStatus.textContent = message
}

function renderAlertScenarios() {
  if (!alertScenarioList) return
  alertScenarioList.innerHTML = ""
  if (!state.alertScenarios.length) {
    appendInsightMessage(
      alertScenarioList,
      "No alert scenarios saved",
      "Create separate Market, Shopping List, and Vendor rules above."
    )
    return
  }
  for (const scenario of state.alertScenarios) {
    const card = document.createElement("article")
    card.className = "scenario-card"
    const heading = document.createElement("div")
    const title = document.createElement("strong")
    title.textContent = scenario.name
    const type = document.createElement("span")
    type.className = "scenario-type"
    type.textContent =
      scenario.type === "shopping"
        ? "Shopping List"
        : scenario.type === "vendor"
        ? "Vendoring"
        : "Any Market item"
    heading.append(title, type)
    const details = document.createElement("p")
    if (scenario.type === "vendor") {
      details.textContent = `${formatMarketCopper(
        scenario.minVendorUnitProfitCopper
      )} minimum profit/item · ${formatMarketCopper(
        scenario.minVendorRealmProfitCopper
      )} minimum realm profit`
    } else {
      const overrideCount = Object.keys(
        scenario.itemDiscountOverrides || {}
      ).length
      details.textContent = `${Number(
        scenario.minDiscountPercent || 0
      )}% under market · ${formatMarketCopper(
        scenario.minProfitCopper
      )} minimum profit · ${formatMarketPercent(
        scenario.minSaleRate
      )} minimum sale rate · ${
        scenario.maxBuyoutCopper
          ? `${formatMarketCopper(scenario.maxBuyoutCopper)} maximum buyout`
          : "No maximum buyout"
      }${overrideCount ? ` · ${overrideCount} item override(s)` : ""}`
    }
    const actions = document.createElement("div")
    actions.className = "scenario-card-actions"
    const toggle = document.createElement("button")
    toggle.type = "button"
    toggle.textContent = scenario.enabled === false ? "Enable" : "Disable"
    toggle.addEventListener("click", () =>
      saveAlertScenarios(
        state.alertScenarios.map((entry) =>
          entry.id === scenario.id
            ? { ...entry, enabled: entry.enabled === false }
            : entry
        ),
        `${scenario.name} ${
          scenario.enabled === false ? "enabled" : "disabled"
        }.`
      )
    )
    const edit = document.createElement("button")
    edit.type = "button"
    edit.textContent = "Edit"
    edit.addEventListener("click", () => editAlertScenario(scenario))
    const remove = document.createElement("button")
    remove.type = "button"
    remove.className = "danger"
    remove.textContent = "Delete"
    remove.addEventListener("click", () =>
      saveAlertScenarios(
        state.alertScenarios.filter((entry) => entry.id !== scenario.id),
        `${scenario.name} deleted.`
      )
    )
    actions.append(toggle, edit, remove)
    card.classList.toggle("disabled", scenario.enabled === false)
    card.append(heading, details, actions)
    alertScenarioList.appendChild(card)
  }
}

function marketAgeCell(value, missing = "Unknown") {
  return marketCell(value ? formatRealmUpdateAge(value) : missing)
}

function getMarketColumns() {
  if (marketScanMode === "items") {
    return [
      {
        key: "item",
        label: "Item",
        value: (row) => resolvedMarketItemName(row),
        display: (row) =>
          marketCell(
            resolvedMarketItemName(row),
            `Item ID ${row.itemId}`,
            wowheadItemUrl(row.itemId)
          ),
      },
      {
        key: "realm",
        label: "Realm",
        value: (row) => marketRealmNames(row.realmNames),
      },
      {
        key: "buyout",
        label: "Buyout",
        value: (row) => Number(row.buyout) / 10000,
        display: (row) => marketCell(formatMarketCopper(row.buyout)),
      },
      {
        key: "target",
        label: "Shopping-list max",
        value: (row) => Number(row.targetPrice) / 10000,
        display: (row) => marketCell(formatMarketCopper(row.targetPrice)),
      },
      {
        key: "savings",
        label: "Below max by",
        value: (row) => Number(row.savings) / 10000,
        display: (row) => marketCell(formatMarketCopper(row.savings)),
      },
      {
        key: "discount",
        label: "Discount",
        value: (row) => Number(row.discountPercent || 0),
        display: (row) =>
          marketCell(`${Number(row.discountPercent || 0).toFixed(1)}%`),
      },
      {
        key: "quantity",
        label: "Qty at lowest",
        value: (row) => Number(row.quantityAtMin || 0),
        display: (row) =>
          marketCell(
            Number(row.quantityAtMin || 0).toLocaleString(),
            `${Number(row.totalQuantity || 0).toLocaleString()} matching listed`
          ),
      },
      {
        key: "firstSeen",
        label: "First seen by AAA",
        value: (row) => new Date(row.firstSeenAt || 0).getTime(),
        display: (row) => marketAgeCell(row.firstSeenAt, "Not tracked yet"),
      },
      {
        key: "ahAge",
        label: "AH data age",
        value: (row) => new Date(row.ahPulledAt || 0).getTime(),
        display: (row) => marketAgeCell(row.ahPulledAt, "No cached AH data"),
      },
    ]
  }

  if (marketScanMode === "pets") {
    return [
      {
        key: "pet",
        label: "Pet",
        value: (row) => resolvedMarketPetName(row),
        display: (row) =>
          marketCell(resolvedMarketPetName(row), `Pet ID ${row.petId}`),
      },
      {
        key: "realm",
        label: "Realm",
        value: (row) => marketRealmNames(row.realmNames),
      },
      {
        key: "buyout",
        label: "Buyout",
        value: (row) => Number(row.buyout) / 10000,
        display: (row) => marketCell(formatMarketCopper(row.buyout)),
      },
      {
        key: "target",
        label: "Shopping-list max",
        value: (row) => Number(row.targetPrice) / 10000,
        display: (row) => marketCell(formatMarketCopper(row.targetPrice)),
      },
      {
        key: "savings",
        label: "Below max by",
        value: (row) => Number(row.savings) / 10000,
        display: (row) => marketCell(formatMarketCopper(row.savings)),
      },
      { key: "level", label: "Level", value: (row) => Number(row.level) },
      {
        key: "quality",
        label: "Quality",
        value: (row) => Number(row.quality),
        display: (row) => marketCell(getQualityLabel(row.quality)),
      },
      { key: "breed", label: "Breed", value: (row) => Number(row.breed) },
      {
        key: "quantity",
        label: "Qty at lowest",
        value: (row) => Number(row.quantityAtMin || 0),
      },
      {
        key: "firstSeen",
        label: "First seen by AAA",
        value: (row) => new Date(row.firstSeenAt || 0).getTime(),
        display: (row) => marketAgeCell(row.firstSeenAt, "Not tracked yet"),
      },
      {
        key: "ahAge",
        label: "AH data age",
        value: (row) => new Date(row.ahPulledAt || 0).getTime(),
        display: (row) => marketAgeCell(row.ahPulledAt, "No cached AH data"),
      },
    ]
  }

  return [
    {
      key: "item",
      label: "Item",
      value: (row) => resolvedMarketItemName(row),
      display: (row) =>
        marketCell(
          resolvedMarketItemName(row),
          `Item ID ${row.itemId}`,
          wowheadItemUrl(row.itemId)
        ),
    },
    {
      key: "buyRealm",
      label: "Buy realm",
      value: (row) => marketRealmNames(row.buyRealmNames),
    },
    {
      key: "buyout",
      label: "Buyout",
      value: (row) => Number(row.currentBuyout) / 10000,
      display: (row) =>
        marketCell(
          formatMarketCopper(row.currentBuyout),
          Number(row.totalQuantity) > 0
            ? `${Number(row.totalQuantity).toLocaleString()} total listed`
            : ""
        ),
    },
    {
      key: "quantity",
      label: "Qty at lowest",
      value: (row) => Number(row.quantityAtMin || 0),
    },
    {
      key: "sellRealm",
      label: "Best sell realm",
      value: (row) => marketRealmNames(row.sellRealmNames),
    },
    {
      key: "tsmMarket",
      label: "TSM market there",
      value: (row) => Number(row.tsmMarket) / 10000,
      display: (row) => marketCell(formatMarketCopper(row.tsmMarket)),
    },
    {
      key: "profit",
      label: "Estimated profit",
      value: (row) => Number(row.estimatedProfit) / 10000,
      display: (row) => marketCell(formatMarketCopper(row.estimatedProfit)),
    },
    {
      key: "discount",
      label: "Discount",
      value: (row) => Number(row.discountPercent || 0),
      display: (row) =>
        marketCell(`${Number(row.discountPercent || 0).toFixed(1)}%`),
    },
    {
      key: "saleRate",
      label: "Sale rate used",
      value: (row) => Number(row.rateUsed || 0) * 100,
      display: (row) =>
        marketCell(
          formatMarketPercent(row.rateUsed),
          row.rateSource === "aaa-observed"
            ? `AAA observed; ${row.observedSample} resolved samples`
            : "TSM regional fallback"
        ),
    },
    {
      key: "soldPerDay",
      label: "TSM sold/day",
      value: (row) => Number(row.soldPerDay || 0),
      display: (row) =>
        marketCell(
          Number(row.soldPerDay || 0).toLocaleString(undefined, {
            maximumFractionDigits: 3,
          })
        ),
    },
    {
      key: "firstSeen",
      label: "First seen by AAA",
      value: (row) => new Date(row.firstSeenAt || 0).getTime(),
      display: (row) => marketAgeCell(row.firstSeenAt, "Not tracked yet"),
    },
    {
      key: "tsmAge",
      label: "TSM data age",
      value: (row) => new Date(row.tsmUpdatedAt || 0).getTime(),
      display: (row) => marketAgeCell(row.tsmUpdatedAt),
    },
    {
      key: "ahAge",
      label: "AH data age",
      value: (row) => new Date(row.ahPulledAt || 0).getTime(),
      display: (row) => marketAgeCell(row.ahPulledAt, "No cached AH data"),
    },
  ]
}

function marketFilterMatches(value, filter) {
  const query = String(filter || "").trim()
  if (!query) return true
  const comparison = query.match(/^(<=|>=|<|>|=)\s*(-?\d+(?:\.\d+)?)$/)
  const numericValue = Number(value)
  if (comparison && Number.isFinite(numericValue)) {
    const expected = Number(comparison[2])
    if (comparison[1] === "<=") return numericValue <= expected
    if (comparison[1] === ">=") return numericValue >= expected
    if (comparison[1] === "<") return numericValue < expected
    if (comparison[1] === ">") return numericValue > expected
    return numericValue === expected
  }
  return String(value ?? "")
    .toLowerCase()
    .includes(query.toLowerCase())
}

function getVisibleMarketRows(columns) {
  const source =
    marketScanMode === "deals" ? marketScanData?.deals : marketScanData?.results
  const rows = Array.isArray(source) ? [...source] : []
  const filtered = rows.filter((row) =>
    columns.every((column) =>
      marketFilterMatches(column.value(row), marketFilters[column.key])
    )
  )
  const sortColumn = columns.find((column) => column.key === marketSort.key)
  if (sortColumn) {
    filtered.sort((left, right) => {
      const leftValue = sortColumn.value(left)
      const rightValue = sortColumn.value(right)
      const comparison =
        typeof leftValue === "number" && typeof rightValue === "number"
          ? leftValue - rightValue
          : String(leftValue).localeCompare(String(rightValue), undefined, {
              numeric: true,
              sensitivity: "base",
            })
      return marketSort.direction === "asc" ? comparison : -comparison
    })
  }
  return { sourceCount: rows.length, rows: filtered }
}

function renderMarketTableHead(columns) {
  if (!marketResultsHead) return
  marketResultsHead.innerHTML = ""
  const labels = document.createElement("tr")
  const filters = document.createElement("tr")
  filters.className = "market-filter-row"
  for (const column of columns) {
    const header = document.createElement("th")
    header.dataset.marketSort = column.key
    header.tabIndex = 0
    const arrow =
      marketSort.key === column.key
        ? marketSort.direction === "asc"
          ? " ▲"
          : " ▼"
        : ""
    header.textContent = `${column.label}${arrow}`
    const toggleSort = () => {
      marketSort = {
        key: column.key,
        direction:
          marketSort.key === column.key && marketSort.direction === "asc"
            ? "desc"
            : "asc",
      }
      renderMarketScanResults()
    }
    header.addEventListener("click", toggleSort)
    header.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        toggleSort()
      }
    })
    labels.appendChild(header)

    const filterHeader = document.createElement("th")
    const input = document.createElement("input")
    input.className = "market-column-filter"
    input.type = "text"
    input.placeholder = "Filter…"
    input.title = "Text contains, or use numeric filters such as >=100 or <5"
    input.setAttribute("aria-label", `Filter ${column.label}`)
    input.value = marketFilters[column.key] || ""
    input.addEventListener("input", () => {
      marketFilters[column.key] = input.value
      renderMarketTableBody(columns)
    })
    filterHeader.appendChild(input)
    filters.appendChild(filterHeader)
  }
  marketResultsHead.append(labels, filters)
}

function renderMarketTableBody(columns) {
  if (!marketResultsBody || !marketResultsEmpty || !marketScanSummary) return
  marketResultsBody.innerHTML = ""
  marketScanSummary.innerHTML = ""
  const { sourceCount, rows } = getVisibleMarketRows(columns)
  marketResultsEmpty.style.display = rows.length ? "none" : "block"
  marketResultsEmpty.textContent = marketScanData
    ? "No rows match the current column filters."
    : "No market scan has been run yet."
  const summaryValues = [
    `${Number(marketScanData?.scannedRealms || 0)} connected realms scanned`,
    `${rows.length.toLocaleString()} visible of ${sourceCount.toLocaleString()} loaded`,
    `${Number(
      marketScanData?.totalMatches || sourceCount
    ).toLocaleString()} total matches`,
  ]
  for (const value of summaryValues) {
    const chip = document.createElement("span")
    chip.className = "market-summary-chip"
    chip.textContent = value
    marketScanSummary.appendChild(chip)
  }

  for (const row of rows) {
    const tr = document.createElement("tr")
    for (const column of columns) {
      const rendered = column.display
        ? column.display(row)
        : marketCell(column.value(row))
      appendMarketCell(tr, rendered.main, rendered.detail, rendered.href)
    }
    marketResultsBody.appendChild(tr)
  }
}

function renderMarketScanResults() {
  const columns = getMarketColumns()
  renderMarketTableHead(columns)
  renderMarketTableBody(columns)
}

async function runMarketDealScan() {
  if (!marketDealScanBtn || !marketScanStatus) return
  setMarketScanButtonsDisabled(true)
  marketScanStatus.textContent =
    "Checking every cached listing against the best TSM sell market…"
  try {
    const region = state.megaData?.WOW_REGION || "EU"
    const result = await window.aaa.scanTsmDeals({
      region,
      minDiscountPercent: Number(marketMinDiscount?.value || 0),
      minProfitCopper:
        Math.max(0, Number(marketMinProfitGold?.value || 0)) * 10000,
      minSaleRate: Math.max(0, Number(marketMinSaleRate?.value || 0)) / 100,
      maxBuyoutCopper:
        Math.max(0, Number(marketMaxBuyoutGold?.value || 0)) * 10000,
      limit: Number(marketResultLimit?.value || 200),
    })
    if (result?.error) throw new Error(result.error)
    marketScanMode = "deals"
    marketSort = { key: "", direction: "desc" }
    marketFilters = {}
    marketScanData = result
    if (marketMethodNote) {
      marketMethodNote.textContent =
        "Market discovery checks every current cached listing, finds the strongest saved realm to sell it on, and ranks deals by estimated profit multiplied by sale rate. Verify the exact item variant before buying; TSM values are base-item aggregates."
    }
    const warnings = Array.isArray(result.warnings)
      ? ` ${result.warnings.join(" ")}`
      : ""
    marketScanStatus.textContent = `Found ${result.totalMatches.toLocaleString()} possible deals across ${
      result.scannedRealms
    } connected realms.${warnings}`
    renderMarketScanResults()
    fetchItemNames().then(() => renderMarketScanResults())
    window.aaa
      .captureMarketMetrics({
        region,
        itemIds: (result.deals || []).map((deal) => deal.itemId),
      })
      .catch(() => {})
    captureMarketDealsAsAlerts(result)
  } catch (error) {
    marketScanStatus.textContent = `Market scan failed: ${
      error.message || error
    }`
  } finally {
    setMarketScanButtonsDisabled(false)
  }
}

function setMarketScanButtonsDisabled(disabled) {
  if (marketDealScanBtn) marketDealScanBtn.disabled = disabled
  if (marketItemListScanBtn) marketItemListScanBtn.disabled = disabled
  if (marketPetListScanBtn) marketPetListScanBtn.disabled = disabled
}

async function runMarketShoppingListScan(mode) {
  if (!marketScanStatus) return
  const isPets = mode === "pets"
  setMarketScanButtonsDisabled(true)
  marketScanStatus.textContent = isPets
    ? "Searching cached auctions for pets that match your Pet shopping list…"
    : "Searching cached auctions for listings below your Shopping List prices…"
  try {
    const region = state.megaData?.WOW_REGION || "EU"
    const result = await window.aaa.scanMarketShoppingList({
      region,
      mode,
      limit: Number(marketResultLimit?.value || 200),
    })
    if (result?.error) throw new Error(result.error)
    marketScanMode = mode
    marketSort = { key: "savings", direction: "desc" }
    marketFilters = {}
    marketScanData = result
    marketScanStatus.textContent = `Found ${Number(
      result.totalMatches || 0
    ).toLocaleString()} matches from ${Number(
      result.listSize || 0
    ).toLocaleString()} ${
      isPets ? "pet" : "item"
    } shopping-list entries across ${Number(
      result.scannedRealms || 0
    )} connected realms.`
    if (marketMethodNote) {
      marketMethodNote.textContent = isPets
        ? "Pet shopping-list scan uses each saved pet's maximum price, minimum level, minimum quality, and excluded breeds. Results remain separated by level, quality, and breed."
        : "Shopping List scan checks the maximum buy price saved on the Shopping List tab. Only current listings at or below that price appear."
    }
    renderMarketScanResults()
    const nameRequest = isPets ? fetchPetNames() : fetchItemNames()
    nameRequest.then(() => renderMarketScanResults())
  } catch (error) {
    marketScanStatus.textContent = `Shopping-list scan failed: ${
      error.message || error
    }`
  } finally {
    setMarketScanButtonsDisabled(false)
  }
}

function captureMarketDealsAsAlerts(result) {
  const deals = Array.isArray(result?.deals) ? result.deals : []
  const fields = buildCondensedAlertFields(deals, buildMarketAlertField)
  if (fields.length) {
    appendAlertEmbed({
      title: `${result.region} MARKET SCAN FOUND!`,
      description: `${deals.length.toLocaleString()} finding${
        deals.length === 1 ? "" : "s"
      }; showing the top ${fields.length}.`,
      fields,
      timestamp: new Date().toISOString(),
    })
  }
}

function buildMarketAlertField(deal) {
  return {
    name: resolvedMarketItemName(deal),
    inline: true,
    value: [
      `Realm: ${marketRealmNames(deal.buyRealmNames)}`,
      `Buy: ${formatMarketCopper(deal.currentBuyout)}`,
      `Value: ${formatMarketCopper(deal.tsmMarket)}`,
      `Estimated Profit: ${formatMarketCopper(deal.estimatedProfit)}`,
      compactItemLinks(deal.itemId),
    ]
      .filter(Boolean)
      .join("\n"),
  }
}

function buildCondensedAlertFields(rows, makeField, characterBudget = 4800) {
  const fields = []
  let characters = 0
  for (const row of rows) {
    const field = makeField(row)
    const size =
      String(field.name || "").length + String(field.value || "").length
    if (
      fields.length >= 25 ||
      (fields.length && characters + size > characterBudget)
    ) {
      break
    }
    fields.push(field)
    characters += size
  }
  return fields
}

function marketFindingSignature(deal) {
  return [
    deal.itemId,
    deal.buyRealmId,
    deal.currentBuyout,
    deal.firstSeenAt || "untracked",
  ].join(":")
}

function vendorFindingSignature(row) {
  return [
    row.itemId,
    row.realmId,
    row.unitBuyout,
    row.vendorUnitPrice,
    row.firstSeenAt || "untracked",
  ].join(":")
}

function takeNewContinuousFindings(rows, seen, signatureFor) {
  const fresh = []
  for (const row of rows) {
    const signature = signatureFor(row)
    if (!seen.has(signature)) fresh.push(row)
    seen.add(signature)
  }
  return fresh
}

function buildContinuousMarketEmbed(result, deals, scenarioNames = []) {
  const fields = buildCondensedAlertFields(deals, buildMarketAlertField)
  return {
    title: `${result.region} MARKET SCAN FOUND!`,
    description: `${deals.length.toLocaleString()} new finding${
      deals.length === 1 ? "" : "s"
    }; showing the top ${fields.length}.${
      scenarioNames.length ? `\n\nRules: ${scenarioNames.join(", ")}.` : ""
    }`,
    color: 0x4ea7ff,
    fields,
    timestamp: new Date().toISOString(),
  }
}

function buildContinuousVendorEmbed(result, rows, scenarioNames = []) {
  const realms = new Map()
  for (const row of rows) {
    const key = String(row.realmId || marketRealmNames(row.realmNames))
    if (!realms.has(key)) realms.set(key, marketRealmNames(row.realmNames))
  }
  const names = Array.from(realms.values()).sort((left, right) =>
    left.localeCompare(right)
  )
  return {
    title: `${result.region} VENDORING REQUIREMENTS MET`,
    description: `Your vendoring requirements were met for ${
      names.length
    } realm${names.length === 1 ? "" : "s"}:\n${names
      .map((name) => `• ${name}`)
      .join("\n")}${
      scenarioNames.length ? `\n\nRules: ${scenarioNames.join(", ")}.` : ""
    }`,
    color: 0x4ad295,
    fields: [],
    timestamp: new Date().toISOString(),
  }
}

async function runContinuousAlertCycle({ monitorId, initial = false } = {}) {
  if (!monitorId || continuousAlertCycleRunning) return
  continuousAlertCycleRunning = true
  const config = state.megaData || {}
  const region = config.WOW_REGION || "EU"
  try {
    appendLog(
      "Checking for new AH and TSM data before rerunning alert filters…\n"
    )
    const refreshResult = await refreshAllRealmData({
      quiet: true,
      regionOverride: region,
      forceAh: true,
    })
    if (!state.processRunning) return
    const hasNewData = Boolean(
      initial ||
        Number(refreshResult?.tsmResult?.updated || 0) > 0 ||
        (refreshResult?.ahResults || []).some(
          (result) => result?.success && !result?.upToDate
        )
    )
    if (!hasNewData) {
      appendLog("No newer AH or TSM feed was available yet.\n")
      return
    }
    ahData = null
    const embeds = []

    const savedScenarios = Array.isArray(state.alertScenarios)
      ? state.alertScenarios.filter((scenario) => scenario.enabled !== false)
      : []
    const scenarios = savedScenarios

    const marketScenarios = scenarios.filter((scenario) =>
      ["market", "shopping"].includes(scenario.type)
    )
    const mergedMarket = new Map()
    let latestMarketResult = null
    for (const scenario of marketScenarios) {
      const marketResult = await window.aaa.scanTsmDeals({
        region,
        minDiscountPercent: Number(scenario.minDiscountPercent || 0),
        minProfitCopper: Number(scenario.minProfitCopper || 0),
        minSaleRate: Number(scenario.minSaleRate || 0),
        maxBuyoutCopper: Number(scenario.maxBuyoutCopper || 0),
        includeItemIds:
          scenario.type === "shopping"
            ? Object.keys(state.desiredItems || {}).map(Number)
            : null,
        itemDiscountOverrides: scenario.itemDiscountOverrides || {},
        limit: Number(config.MARKET_SCAN_RESULT_LIMIT || 200),
      })
      if (marketResult?.error) {
        appendLog(`${scenario.name} failed: ${marketResult.error}\n`)
        continue
      }
      latestMarketResult = marketResult
      for (const deal of marketResult.deals || []) {
        const signature = marketFindingSignature(deal)
        const saved = mergedMarket.get(signature)
        if (saved) {
          saved.matchedScenarios.push(scenario.name)
        } else {
          mergedMarket.set(signature, {
            ...deal,
            matchedScenarios: [scenario.name],
          })
        }
      }
    }
    if (latestMarketResult) {
      const deals = Array.from(mergedMarket.values()).sort(
        (left, right) => Number(right.score || 0) - Number(left.score || 0)
      )
      marketScanMode = "deals"
      marketScanData = {
        ...latestMarketResult,
        deals,
        totalMatches: deals.length,
      }
      const fresh = takeNewContinuousFindings(
        deals,
        continuousMarketFindingsSeen,
        marketFindingSignature
      )
      if (fresh.length) {
        embeds.push(
          buildContinuousMarketEmbed(
            latestMarketResult,
            fresh,
            Array.from(new Set(fresh.flatMap((deal) => deal.matchedScenarios)))
          )
        )
        window.aaa
          .captureMarketMetrics({
            region,
            itemIds: fresh.map((deal) => deal.itemId),
          })
          .catch(() => {})
      }
      const marketView = document.querySelector('.view[data-view="market"]')
      if (marketView?.classList.contains("active")) renderMarketScanResults()
    }

    const vendorScenarios = scenarios.filter(
      (scenario) => scenario.type === "vendor"
    )
    const mergedVendor = new Map()
    let latestVendorResult = null
    for (const scenario of vendorScenarios) {
      const vendorResult = await window.aaa.scanVendorCache({
        region,
        minUnitProfitCopper: Number(scenario.minVendorUnitProfitCopper || 0),
        minRealmProfitCopper: Number(scenario.minVendorRealmProfitCopper || 0),
        limit: 1000,
      })
      if (vendorResult?.error) {
        appendLog(`${scenario.name} failed: ${vendorResult.error}\n`)
        continue
      }
      latestVendorResult = vendorResult
      for (const row of vendorResult.results || []) {
        const signature = vendorFindingSignature(row)
        const saved = mergedVendor.get(signature)
        if (saved) saved.matchedScenarios.push(scenario.name)
        else {
          mergedVendor.set(signature, {
            ...row,
            matchedScenarios: [scenario.name],
          })
        }
      }
    }
    if (latestVendorResult) {
      const rows = Array.from(mergedVendor.values()).sort(
        (left, right) =>
          Number(right.totalProfit || 0) - Number(left.totalProfit || 0)
      )
      replaceVendoringResultsFromScan(rows, region)
      const fresh = takeNewContinuousFindings(
        rows,
        continuousVendorFindingsSeen,
        vendorFindingSignature
      )
      if (fresh.length) {
        embeds.push(
          buildContinuousVendorEmbed(
            latestVendorResult,
            fresh,
            Array.from(new Set(fresh.flatMap((row) => row.matchedScenarios)))
          )
        )
      }
    }

    const delivery = await window.aaa.sendCondensedAlerts({
      monitorId,
      embeds: embeds.slice(0, 2),
    })
    if (!delivery?.ignored) {
      appendLog(
        `Alert cycle complete: ${Number(delivery?.sent || 0)} condensed alert${
          Number(delivery?.sent || 0) === 1 ? "" : "s"
        } sent.\n`
      )
    }
    const auctionView = document.querySelector('.view[data-view="market"]')
    if (auctionView?.classList.contains("active") && !ahRunning) {
      runAuctionHouseQuery()
    }
  } catch (error) {
    appendLog(`Condensed alert cycle failed: ${error.message || error}\n`)
  } finally {
    continuousAlertCycleRunning = false
  }
}

function renderRealmUpdates() {
  if (!realmUpdatesBody || !realmUpdatesEmpty || !realmUpdatesSummary) return
  const entries = Object.values(state.realmUpdates || {}).sort(
    (a, b) =>
      new Date(b.retrievedAt || 0).getTime() -
      new Date(a.retrievedAt || 0).getTime()
  )
  realmUpdatesBody.innerHTML = ""
  realmUpdatesEmpty.style.display = entries.length ? "none" : "block"
  realmUpdatesSummary.textContent = entries.length
    ? `${entries.length} dataset${
        entries.length === 1 ? "" : "s"
      } tracked. Newest retrieval: ${formatRealmUpdateDate(
        entries[0].retrievedAt
      )}.`
    : "Waiting for the first successful realm dump retrieval."

  for (const update of entries) {
    const row = document.createElement("tr")
    const names = Array.isArray(update.dataSetName)
      ? update.dataSetName.join(", ")
      : String(update.dataSetName || "Unknown realm")
    const values = [
      update.source || "Blizzard AH",
      update.region || "—",
      names,
      update.connectedRealmId ?? update.dataSetID ?? "—",
      formatRealmUpdateDate(update.lastUploadTimeRaw),
      formatRealmUpdateDate(update.retrievedAt),
      formatRealmUpdateAge(update.retrievedAt),
    ]
    for (const value of values) {
      const cell = document.createElement("td")
      cell.textContent = String(value)
      row.appendChild(cell)
    }
    realmUpdatesBody.appendChild(row)
  }
}

async function loadRealmUpdates() {
  try {
    state.realmUpdates = (await window.aaa.loadRealmUpdates()) || {}
    renderRealmUpdates()
  } catch (error) {
    appendLog(`Failed to load realm updates: ${error.message || error}\n`)
  }
}

function vendoringDataPulledAt(row) {
  if (row.auction_pulled_at) return row.auction_pulled_at
  const region = String(row.region || state.megaData?.WOW_REGION || "")
  const realmId = Number(row.realmID || row.realmId)
  const update = state.realmUpdates?.[`${region}:${realmId}`]
  return update?.retrievedAt || row.time || ""
}

function vendoringCopperValue(value) {
  const text = String(value || "").toLowerCase()
  const gold = Number(text.match(/([\d,]+)g/)?.[1]?.replace(/,/g, "") || 0)
  const silver = Number(text.match(/(\d+)s/)?.[1] || 0)
  const copper = Number(text.match(/(\d+)c/)?.[1] || 0)
  return gold * 10000 + silver * 100 + copper
}

function vendoringSortValue(row, column) {
  if (
    [
      "buyoutPrice",
      "vendorPrice",
      "profit",
      "totalProfit",
      "realmProfit",
    ].includes(column)
  ) {
    return vendoringCopperValue(row[column])
  }
  if (["itemLevel", "quantity"].includes(column)) {
    const value = Number(row[column])
    return Number.isFinite(value) ? value : -1
  }
  if (["firstSeenAt", "dataPulledAt"].includes(column)) {
    const timestamp = new Date(row[column]).getTime()
    return Number.isFinite(timestamp) ? timestamp : 0
  }
  return String(row[column] || "").toLowerCase()
}

function captureVendoringResults(embed) {
  if (!/VENDOR PROFIT FOUND/i.test(String(embed?.title || ""))) return
  const rows = buildSpreadsheetRowsForEmbed(embed)
  // Condensed Start Alerts embeds deliberately omit internal totals. The raw
  // scan rows already updated the Vendoring table before the embed was sent.
  if (
    rows.length > 0 &&
    rows.every(
      (row) =>
        !row.realm_vendor_profit && (row["Vendor Buy"] || row["Vendor buy"])
    )
  ) {
    return
  }
  for (const row of rows) {
    const itemName = String(row.item || "")
      .replace(/^VENDOR\s*•\s*/i, "")
      .trim()
    if (!itemName || itemName === "Unknown Item") continue
    const realmValue = row.realmNames || row.realmName || row.Realm
    const realm = Array.isArray(realmValue)
      ? realmValue.join(", ")
      : String(realmValue || `Realm ${row.realmID || ""}`)
    const buyoutPrice =
      row.unit_buy_price || row.buyout_prices || row.Buy || "—"
    const vendorPrice =
      row.vendor_unit_price || row["Vendor buy"] || row["Vendor Buy"] || "—"
    const quantity = Math.max(
      1,
      Number(row.quantity || row["Count at this price"]) || 1
    )
    const unitProfitCopper = Math.max(
      0,
      vendoringCopperValue(vendorPrice) - vendoringCopperValue(buyoutPrice)
    )
    const unitProfit = formatMarketCopper(unitProfitCopper)
    const totalProfit = formatMarketCopper(unitProfitCopper * quantity)
    const itemLevel = row.vendor_item_level ?? "Base"
    const key = `${row.region || ""}:${row.realmID || ""}:${
      row.itemID || itemName
    }:${itemName}:${itemLevel}:${vendorPrice}:${buyoutPrice}`
    vendoringResults.set(key, {
      key,
      itemName,
      realm,
      itemLevel,
      buyoutPrice,
      quantity,
      vendorPrice,
      profit: row.unit_profit || unitProfit,
      totalProfit: row.total_profit || totalProfit,
      realmProfit: row.realm_vendor_profit || "—",
      firstSeenAt: row.auction_first_seen_at || "",
      dataPulledAt: vendoringDataPulledAt(row),
    })
  }
  renderVendoringResults()
}

function replaceVendoringResultsFromScan(rows, region) {
  const previousSelection = new Set(selectedVendoringResults)
  vendoringResults.clear()
  selectedVendoringResults.clear()
  for (const row of rows) {
    const itemName = String(row.itemName || "").trim()
    if (!itemName) continue
    const realm = marketRealmNames(row.realmNames)
    const itemLevel = row.itemLevel ?? "Base"
    const buyoutPrice = formatMarketCopper(row.unitBuyout)
    const vendorPrice = formatMarketCopper(row.vendorUnitPrice)
    const quantity = Math.max(1, Number(row.quantity) || 1)
    const unitProfit = Math.floor(Number(row.totalProfit || 0) / quantity)
    const key = `${region || ""}:${row.realmId || ""}:${
      row.itemId || itemName
    }:${itemName}:${itemLevel}:${row.vendorUnitPrice || ""}:${
      row.unitBuyout || ""
    }`
    vendoringResults.set(key, {
      key,
      itemName,
      realm,
      itemLevel,
      buyoutPrice,
      quantity,
      vendorPrice,
      profit: formatMarketCopper(unitProfit),
      totalProfit: formatMarketCopper(row.totalProfit),
      realmProfit: formatMarketCopper(row.realmProfit),
      firstSeenAt: String(row.firstSeenAt || ""),
      dataPulledAt: String(row.ahPulledAt || ""),
    })
    if (previousSelection.has(key)) selectedVendoringResults.add(key)
  }
  renderVendoringResults()
}

function renderVendoringResults() {
  if (!vendoringResultsBody) return
  const allRows = Array.from(vendoringResults.values())
  const nameFilter = String(vendoringNameFilter?.value || "")
    .trim()
    .toLowerCase()
  const realmFilter = String(vendoringRealmFilter?.value || "")
  const realmNames = Array.from(
    new Set(allRows.map((row) => row.realm).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b))
  if (vendoringRealmFilter) {
    const currentRealm = vendoringRealmFilter.value
    vendoringRealmFilter.innerHTML = '<option value="">All realms</option>'
    for (const realmName of realmNames) {
      const option = document.createElement("option")
      option.value = realmName
      option.textContent = realmName
      vendoringRealmFilter.appendChild(option)
    }
    vendoringRealmFilter.value = realmNames.includes(currentRealm)
      ? currentRealm
      : ""
  }
  const rows = allRows
    .filter(
      (row) =>
        (!nameFilter || row.itemName.toLowerCase().includes(nameFilter)) &&
        (!realmFilter || row.realm === realmFilter)
    )
    .sort((a, b) => {
      const av = vendoringSortValue(a, vendoringSort.column)
      const bv = vendoringSortValue(b, vendoringSort.column)
      const comparison =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv))
      return vendoringSort.direction === "asc" ? comparison : -comparison
    })
  document.querySelectorAll("[data-vendoring-sort]").forEach((header) => {
    const baseLabel =
      header.dataset.label || header.textContent.replace(/[▲▼]/g, "").trim()
    header.dataset.label = baseLabel
    header.textContent =
      header.dataset.vendoringSort === vendoringSort.column
        ? `${baseLabel} ${vendoringSort.direction === "asc" ? "▲" : "▼"}`
        : baseLabel
    header.setAttribute(
      "aria-sort",
      header.dataset.vendoringSort === vendoringSort.column
        ? vendoringSort.direction === "asc"
          ? "ascending"
          : "descending"
        : "none"
    )
  })
  vendoringResultsBody.innerHTML = ""
  if (vendoringResultsEmpty) {
    vendoringResultsEmpty.style.display = rows.length ? "none" : "block"
    vendoringResultsEmpty.textContent = allRows.length
      ? "No vendoring opportunities match these filters."
      : "No vendoring opportunities have been found yet."
  }
  if (vendoringSummary) {
    vendoringSummary.textContent = allRows.length
      ? `${rows.length} of ${allRows.length} vendor ${
          allRows.length === 1 ? "opportunity" : "opportunities"
        } shown; ${selectedVendoringResults.size} selected.`
      : "Run Vendor Scan to process recent cached realm files without downloading them again."
  }
  if (copyAuctionatorListBtn) {
    copyAuctionatorListBtn.disabled = selectedVendoringResults.size === 0
  }
  if (selectAllVendoringResults) {
    const visibleSelected = rows.filter((row) =>
      selectedVendoringResults.has(row.key)
    ).length
    selectAllVendoringResults.checked =
      rows.length > 0 &&
      rows.every((row) => selectedVendoringResults.has(row.key))
    selectAllVendoringResults.indeterminate =
      visibleSelected > 0 && !selectAllVendoringResults.checked
  }

  for (const row of rows) {
    const tr = document.createElement("tr")
    const selectCell = document.createElement("td")
    const checkbox = document.createElement("input")
    checkbox.type = "checkbox"
    checkbox.checked = selectedVendoringResults.has(row.key)
    checkbox.setAttribute(
      "aria-label",
      `Select ${row.itemName} on ${row.realm}`
    )
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedVendoringResults.add(row.key)
      else selectedVendoringResults.delete(row.key)
      renderVendoringResults()
    })
    selectCell.appendChild(checkbox)
    tr.appendChild(selectCell)
    const values = [
      row.itemName,
      row.realm,
      row.itemLevel,
      row.buyoutPrice,
      row.quantity,
      row.vendorPrice,
      row.profit,
      row.totalProfit,
      row.realmProfit,
      row.firstSeenAt
        ? formatRealmUpdateAge(row.firstSeenAt)
        : "Not tracked yet",
      row.dataPulledAt ? formatRealmUpdateAge(row.dataPulledAt) : "Unknown",
    ]
    for (const value of values) {
      const td = document.createElement("td")
      td.textContent = String(value)
      tr.appendChild(td)
    }
    vendoringResultsBody.appendChild(tr)
  }
}

selectAllVendoringResults?.addEventListener("change", () => {
  const nameFilter = String(vendoringNameFilter?.value || "")
    .trim()
    .toLowerCase()
  const realmFilter = String(vendoringRealmFilter?.value || "")
  const visibleRows = Array.from(vendoringResults.values()).filter(
    (row) =>
      (!nameFilter || row.itemName.toLowerCase().includes(nameFilter)) &&
      (!realmFilter || row.realm === realmFilter)
  )
  if (selectAllVendoringResults.checked) {
    for (const row of visibleRows) selectedVendoringResults.add(row.key)
  } else {
    for (const row of visibleRows) selectedVendoringResults.delete(row.key)
  }
  renderVendoringResults()
})

vendoringNameFilter?.addEventListener("input", renderVendoringResults)
vendoringRealmFilter?.addEventListener("change", renderVendoringResults)

document.querySelectorAll("[data-vendoring-sort]").forEach((header) => {
  header.tabIndex = 0
  header.addEventListener("click", () => {
    const column = header.dataset.vendoringSort
    if (vendoringSort.column === column) {
      vendoringSort.direction =
        vendoringSort.direction === "asc" ? "desc" : "asc"
    } else {
      vendoringSort.column = column
      vendoringSort.direction = ["itemName", "realm"].includes(column)
        ? "asc"
        : "desc"
    }
    renderVendoringResults()
  })
  header.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      header.click()
    }
  })
})

copyAuctionatorListBtn?.addEventListener("click", async () => {
  const itemNames = Array.from(selectedVendoringResults)
    .map((key) => vendoringResults.get(key)?.itemName)
    .filter(Boolean)
  const uniqueNames = Array.from(new Set(itemNames))
  if (!uniqueNames.length) return
  const now = new Date()
  const pad = (value) => String(value).padStart(2, "0")
  const listName = `Vendoring - ${now.getFullYear()}-${pad(
    now.getMonth() + 1
  )}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}`
  const output = [listName, ...uniqueNames].join("^")
  try {
    await navigator.clipboard.writeText(output)
    flashButton(copyAuctionatorListBtn, "Copied!")
    showToast(
      `Copied ${uniqueNames.length} full item name${
        uniqueNames.length === 1 ? "" : "s"
      } for Auctionator.`,
      "success"
    )
  } catch (err) {
    showToast(`Could not copy Auctionator list: ${err.message || err}`, "error")
  }
})

function renderRealmList() {
  if (!realmList) return
  const region = realmRegionSelect?.value || "EU"
  const realms = state.realmLists[region] || {}
  const filter = realmFilterInput?.value?.toLowerCase() || ""

  realmList.innerHTML = ""

  const entries = Object.entries(realms)
    .filter(([name, id]) => {
      if (!filter) return true
      return name.toLowerCase().includes(filter) || String(id).includes(filter)
    })
    .sort(([a], [b]) => a.localeCompare(b))

  for (const [name, id] of entries) {
    const li = document.createElement("li")
    const nameDiv = document.createElement("div")
    nameDiv.textContent = `Name: ${escapeHtml(name)}; ID: ${id};`
    li.appendChild(nameDiv)

    const removeBtn = document.createElement("button")
    removeBtn.className = "remove-btn"
    removeBtn.setAttribute("data-name", escapeHtml(name))
    removeBtn.setAttribute("data-id", String(id))
    removeBtn.textContent = "Remove"
    li.appendChild(removeBtn)

    li.onclick = (e) => {
      if (e.target.classList.contains("remove-btn")) return
      realmNameInput.value = name
      realmIdInput.value = id
    }
    removeBtn.onclick = (e) => {
      e.stopPropagation()
      removeRealm(name, id)
    }
    realmList.appendChild(li)
  }
}

function openRealmManagement() {
  if (!realmManagementDrawer) return
  renderRealmList()
  realmManagementDrawer.hidden = false
  if (realmDrawerBackdrop) realmDrawerBackdrop.hidden = false
  document.body.classList.add("realm-drawer-open")
  openRealmManager?.setAttribute("aria-expanded", "true")
  realmManagementDrawer.querySelector("select, input, button")?.focus()
}

function closeRealmManagement() {
  if (realmManagementDrawer) realmManagementDrawer.hidden = true
  if (realmDrawerBackdrop) realmDrawerBackdrop.hidden = true
  document.body.classList.remove("realm-drawer-open")
  openRealmManager?.setAttribute("aria-expanded", "false")
}

async function loadRealmLists() {
  try {
    const lists = await window.aaa.loadRealmLists()
    state.realmLists = lists || {}
    renderRealmList()
  } catch (err) {
    console.error("Failed to load realm lists:", err)
  }
}

async function saveRealmList(region) {
  try {
    const realms = state.realmLists[region] || {}
    await window.aaa.saveRealmList(region, realms)
  } catch (err) {
    console.error("Failed to save realm list:", err)
  }
}

async function addRealm(region, name, id) {
  if (!name || !id) return
  if (!state.realmLists[region]) {
    state.realmLists[region] = {}
  }
  state.realmLists[region][name] = Number(id)
  await saveRealmList(region)
  renderRealmList()
  realmNameInput.value = ""
  realmIdInput.value = ""
}

async function removeRealm(name, id) {
  const region = realmRegionSelect?.value || "EU"
  if (!state.realmLists[region]) return
  delete state.realmLists[region][name]
  await saveRealmList(region)
  renderRealmList()
}

async function removeAllRealms() {
  const region = realmRegionSelect?.value || "EU"
  state.realmLists[region] = {}
  await saveRealmList(region)
  renderRealmList()
}

async function resetRealmList() {
  const region = realmRegionSelect?.value || "EU"
  if (!window.REALM_DATA) {
    console.error("Realm data not loaded")
    return
  }
  const defaultList = window.REALM_DATA.getRealmListByRegion(region)
  if (!defaultList) {
    console.error(`No default list for region: ${region}`)
    return
  }
  state.realmLists[region] = { ...defaultList }
  await saveRealmList(region)
  renderRealmList()
}

let realmLookupSequence = 0
let realmLookupTimer = null

async function resolveRealmFromBlizzard({ quiet = false } = {}) {
  const realmName = realmNameInput?.value?.trim()
  if (!realmName) return null
  const sequence = ++realmLookupSequence
  if (realmLookupStatus && !quiet)
    realmLookupStatus.textContent = "Looking up realm…"
  if (reloadRealmBtn) reloadRealmBtn.disabled = true
  try {
    const result = await window.aaa.resolveRealm(
      realmRegionSelect?.value || "EU",
      realmName
    )
    if (sequence !== realmLookupSequence) return null
    if (result?.error) {
      if (realmLookupStatus) realmLookupStatus.textContent = result.error
      return null
    }
    realmIdInput.value = result.id
    if (result.name) realmNameInput.value = result.name
    if (realmLookupStatus) {
      realmLookupStatus.textContent = `Connected realm ID ${result.id} (realm ID ${result.realmId})`
    }
    return result
  } catch (err) {
    if (realmLookupStatus) {
      realmLookupStatus.textContent = `Realm lookup failed: ${
        err.message || err
      }`
    }
    return null
  } finally {
    if (sequence === realmLookupSequence && reloadRealmBtn) {
      reloadRealmBtn.disabled = false
    }
  }
}

realmForm?.addEventListener("submit", async (e) => {
  e.preventDefault()
  const formData = new FormData(e.target)
  const region = formData.get("region") || "EU"
  const result = await resolveRealmFromBlizzard()
  if (result) {
    await addRealm(region, result.name, result.id)
    if (realmLookupStatus) {
      realmLookupStatus.textContent = `${result.name} added with connected realm ID ${result.id}.`
    }
  }
})

reloadRealmBtn?.addEventListener("click", async () => {
  const result = await resolveRealmFromBlizzard()
  if (!result) return
  reloadRealmBtn.disabled = true
  if (realmLookupStatus) {
    realmLookupStatus.textContent = `Pulling latest auctions for ${result.name}…`
  }
  try {
    const pull = await window.aaa.refreshRealmAuctions(
      realmRegionSelect?.value || "EU",
      result.name,
      result.id
    )
    if (pull?.error) {
      if (realmLookupStatus) realmLookupStatus.textContent = pull.error
      return
    }
    const count = Number(pull?.update?.auctionCount || 0).toLocaleString()
    if (realmLookupStatus) {
      realmLookupStatus.textContent = `Latest pull complete: ${count} auctions; connected realm ID ${result.id}.`
    }
  } catch (err) {
    if (realmLookupStatus) {
      realmLookupStatus.textContent = `Latest realm pull failed: ${
        err.message || err
      }`
    }
  } finally {
    reloadRealmBtn.disabled = false
  }
})

realmNameInput?.addEventListener("input", () => {
  clearTimeout(realmLookupTimer)
  realmIdInput.value = ""
  if (realmLookupStatus) realmLookupStatus.textContent = ""
  if (realmNameInput.value.trim().length < 2) return
  realmLookupTimer = setTimeout(
    () => resolveRealmFromBlizzard({ quiet: true }),
    600
  )
})

realmRegionSelect?.addEventListener("change", () => {
  renderRealmList()
})

realmFilterInput?.addEventListener("input", () => {
  renderRealmList()
})

openRealmManager?.addEventListener("click", openRealmManagement)
closeRealmManager?.addEventListener("click", closeRealmManagement)
realmDrawerBackdrop?.addEventListener("click", closeRealmManagement)
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !realmManagementDrawer?.hidden) {
    closeRealmManagement()
  }
})

resetRealmBtn?.addEventListener("click", () => {
  if (confirm(`Reset realm list for ${realmRegionSelect?.value || "EU"}?`)) {
    resetRealmList()
  }
})

removeRealmBtn?.addEventListener("click", () => {
  const name = realmNameInput.value.trim()
  const id = realmIdInput.value
  if (name && id) {
    removeRealm(name, Number(id))
  }
})

removeAllRealmsBtn?.addEventListener("click", () => {
  const region = realmRegionSelect?.value || "EU"
  if (
    confirm(
      `Remove all realms from ${region}? This will empty the entire realm list.`
    )
  ) {
    removeAllRealms()
  }
})

importConfigBtn?.addEventListener("click", () =>
  handleImport("megaData", importConfigBtn)
)
exportConfigBtn?.addEventListener("click", () =>
  handleExport("megaData", exportConfigBtn)
)
pasteConfigBtn?.addEventListener("click", () => handlePasteAAA("megaData"))
copyConfigBtn?.addEventListener("click", () =>
  handleCopyAAA("megaData", copyConfigBtn)
)
importItemsBtn?.addEventListener("click", () =>
  handleImport("desiredItems", importItemsBtn)
)
exportItemsBtn?.addEventListener("click", () =>
  handleExport("desiredItems", exportItemsBtn)
)
pasteItemsBtn?.addEventListener("click", () =>
  handlePasteAAA("desiredItems", pasteItemsBtn)
)
copyItemsBtn?.addEventListener("click", () =>
  handleCopyAAA("desiredItems", copyItemsBtn)
)
pastePBSItemsBtn?.addEventListener("click", () =>
  handlePastePBSItems(pastePBSItemsBtn)
)
pasteTSMItemsBtn?.addEventListener("click", () =>
  handlePasteTSMItems(pasteTSMItemsBtn)
)
copyPBSItemsBtn?.addEventListener("click", () =>
  handleCopyPBSItems(copyPBSItemsBtn)
)
itemFilterInput?.addEventListener("input", () => renderItemList())
ilvlFilterInput?.addEventListener("input", () => renderIlvlRules())
petIlvlFilterInput?.addEventListener("input", () => renderPetIlvlRules())
importIlvlBtn?.addEventListener("click", () =>
  handleImport("ilvlList", importIlvlBtn)
)
exportIlvlBtn?.addEventListener("click", () =>
  handleExport("ilvlList", exportIlvlBtn)
)
pasteIlvlBtn?.addEventListener("click", () =>
  handlePasteAAA("ilvlList", pasteIlvlBtn)
)
copyIlvlBtn?.addEventListener("click", () =>
  handleCopyAAA("ilvlList", copyIlvlBtn)
)
pastePBSIlvlBtn?.addEventListener("click", () =>
  handlePastePBSIlvl(pastePBSIlvlBtn)
)
copyPBSIlvlBtn?.addEventListener("click", () =>
  handleCopyPBSIlvl(copyPBSIlvlBtn)
)
importPetIlvlBtn?.addEventListener("click", () =>
  handleImport("petIlvlList", importPetIlvlBtn)
)
exportPetIlvlBtn?.addEventListener("click", () =>
  handleExport("petIlvlList", exportPetIlvlBtn)
)
pastePetIlvlBtn?.addEventListener("click", () =>
  handlePasteAAA("petIlvlList", pastePetIlvlBtn)
)
const selectDataDirBtn = getElement("select-data-dir-btn")
const resetDataDirBtn = getElement("reset-data-dir-btn")

selectDataDirBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.selectDataDir()
    if (result.canceled) return

    if (result.success) {
      await loadDataDir()
      showToast(
        `Data directory set to: ${result.dataDir}\nPlease restart the app for changes to take effect.`,
        "success",
        5000
      )
    } else {
      showToast(`Failed to set data directory: ${result.error}`, "error")
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, "error")
  }
})

resetDataDirBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.setCustomDataDir(null)
    if (result.success) {
      await loadDataDir()
      showToast(
        `Data directory reset to default.\nPlease restart the app for changes to take effect.`,
        "success",
        5000
      )
    } else {
      showToast(`Failed to reset data directory: ${result.error}`, "error")
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, "error")
  }
})

alertSoundVolumeSlider?.addEventListener("input", () => {
  if (!alertSoundVolumeInput || !alertSoundVolumeSlider) return
  alertSoundVolumeInput.value = alertSoundVolumeSlider.value
})

alertSoundVolumeInput?.addEventListener("input", () => {
  if (!alertSoundVolumeSlider || !alertSoundVolumeInput) return
  const v = normalizeAlertSoundVolumeInput(alertSoundVolumeInput.value)
  alertSoundVolumeInput.value = String(v)
  alertSoundVolumeSlider.value = String(v)
})

alertSoundBrowseBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.selectAlertSoundFile()
    if (result?.canceled || !result?.filePath) return
    if (alertSoundFileInput) {
      alertSoundFileInput.value = result.filePath
    }
  } catch (err) {
    showToast(`Error selecting sound file: ${err.message}`, "error")
  }
})

alertSoundClearBtn?.addEventListener("click", () => {
  if (alertSoundFileInput) {
    alertSoundFileInput.value = ""
  }
})

copyPetIlvlBtn?.addEventListener("click", () =>
  handleCopyAAA("petIlvlList", copyPetIlvlBtn)
)
pastePBSPetIlvlBtn?.addEventListener("click", () =>
  handlePastePBSPetIlvl(pastePBSPetIlvlBtn)
)
copyPBSPetIlvlBtn?.addEventListener("click", () =>
  handleCopyPBSPetIlvl(copyPBSPetIlvlBtn)
)

clearLogScreenBtn?.addEventListener("click", () => {
  logPanel.textContent = ""
  showToast("Log screen cleared. The local log file was preserved.", "success")
})

window.aaa.onMegaLog((line) =>
  appendLog(line, { alreadyTimestamped: true, persist: false })
)
window.aaa.onRealmUpdate((update) => {
  if (!update || update.dataSetID === undefined) return
  state.realmUpdates[`${update.region}:${update.dataSetID}`] = update
  renderRealmUpdates()
})
window.aaa.onMegaAlertEmbed((embed) => {
  if (embed && typeof embed === "object") {
    if (Boolean(state.megaData?.IN_APP_ALERTS_ENABLED)) {
      appendAlertEmbed(embed)
    }
    playAlertSound()
  }
})
window.aaa.onMegaExit((code) => {
  appendLog(`\nProcess exited with code ${code}\n`)
  setRunning(false)
})
window.aaa.onCondensedAlertCycle((payload) => {
  runContinuousAlertCycle(payload)
})

// Listen for zoom changes
window.aaa.onZoomChanged((zoomFactor) => {
  updateZoomDisplay(zoomFactor)
})

// Listen for reload state requests (e.g., after data directory changes)
window.aaa.onReloadState(async () => {
  await loadState()
})

// Zoom button handlers
const zoomInBtn = getElement("zoom-in-btn")
const zoomOutBtn = getElement("zoom-out-btn")

zoomInBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.getZoomLevel()
    const currentZoom = result.zoom || 1.0
    const newZoom = Math.min(currentZoom + 0.1, 3.0) // Max 300%
    await window.aaa.setZoomLevel(newZoom)
    updateZoomDisplay(newZoom)
  } catch (err) {
    console.error("Failed to zoom in:", err)
  }
})

zoomOutBtn?.addEventListener("click", async () => {
  try {
    const result = await window.aaa.getZoomLevel()
    const currentZoom = result.zoom || 1.0
    const newZoom = Math.max(currentZoom - 0.1, 0.25) // Min 25%
    await window.aaa.setZoomLevel(newZoom)
    updateZoomDisplay(newZoom)
  } catch (err) {
    console.error("Failed to zoom out:", err)
  }
})

navButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    showView(btn.dataset.viewTarget)
    if (btn.dataset.viewTarget === "market" && !marketBrowseData) {
      runMarketBrowse()
    }
  })
})

let realmDataRefreshRunning = false

async function refreshAllRealmData({
  quiet = false,
  regionOverride = "",
  forceAh = false,
} = {}) {
  if (realmDataRefreshRunning) return null
  realmDataRefreshRunning = true
  const region =
    regionOverride ||
    realmRegionSelect?.value ||
    state.megaData?.WOW_REGION ||
    "EU"
  const realmEntries = Object.entries(state.realmLists?.[region] || {})
  const connected = new Map()
  for (const [name, rawId] of realmEntries) {
    const id = Number(rawId)
    if (Number.isSafeInteger(id) && id > 0 && !connected.has(id)) {
      connected.set(id, name)
    }
  }
  const commoditySource =
    region === "NA"
      ? { id: -1, name: "NA Commodities" }
      : region === "EU"
      ? { id: -2, name: "EU Commodities" }
      : null
  if (commoditySource) {
    connected.set(commoditySource.id, commoditySource.name)
  }
  if (refreshRealmUpdatesBtn && !quiet) refreshRealmUpdatesBtn.disabled = true
  if (!quiet && realmUpdatesSummary) {
    realmUpdatesSummary.textContent = `Checking ${connected.size} auction sources for newer Blizzard AH and TSM data…`
  }
  try {
    const ahJobs =
      state.processRunning && !forceAh
        ? []
        : Array.from(connected, ([id, name]) =>
            window.aaa.refreshRealmAuctions(region, name, id)
          )
    const [tsmResult, ...ahResults] = await Promise.all([
      window.aaa.refreshTsmMarketData(region),
      ...ahJobs,
    ])
    const ahUpdated = ahResults.filter(
      (result) => result?.success && !result?.upToDate
    ).length
    const ahCurrent = ahResults.filter((result) => result?.upToDate).length
    const errors = ahResults.filter((result) => result?.error).length
    if (
      !marketBrowseData &&
      (ahUpdated > 0 || Number(tsmResult?.updated || 0) > 0)
    ) {
      window.aaa.captureMarketMetrics({ region, itemIds: [] }).catch(() => {})
    }
    await loadRealmUpdates()
    if (marketBrowseData) await runMarketBrowse()
    if (!quiet && realmUpdatesSummary) {
      const ahMessage = state.processRunning
        ? "Blizzard AH updates are being handled by the running alert scanner"
        : `${ahUpdated} AH updated, ${ahCurrent} already current`
      const tsmMessage = tsmResult?.error
        ? `TSM error: ${tsmResult.error}`
        : `${Number(tsmResult?.updated || 0)} TSM updated, ${Number(
            tsmResult?.checked || 0
          )} checked`
      realmUpdatesSummary.textContent = `${ahMessage}; ${tsmMessage}${
        errors ? `; ${errors} AH errors` : ""
      }.`
    }
    return { tsmResult, ahResults }
  } catch (error) {
    if (!quiet && realmUpdatesSummary) {
      realmUpdatesSummary.textContent = `Update check failed: ${
        error.message || error
      }`
    }
    return null
  } finally {
    realmDataRefreshRunning = false
    if (refreshRealmUpdatesBtn) refreshRealmUpdatesBtn.disabled = false
  }
}

refreshRealmUpdatesBtn?.addEventListener("click", () => refreshAllRealmData())

function shouldCheckFeedWindow() {
  const region = String(state.megaData?.WOW_REGION || "EU").toUpperCase()
  let latest = 0
  for (const update of Object.values(state.realmUpdates || {})) {
    if (!/blizzard/i.test(String(update?.source || ""))) continue
    if (String(update?.region || "").toUpperCase() !== region) continue
    const value = new Date(
      update?.lastUploadTimeRaw || update?.retrievedAt || ""
    ).getTime()
    if (Number.isFinite(value)) latest = Math.max(latest, value)
  }
  if (!latest) return true
  const elapsed = Date.now() - latest
  if (elapsed < 59 * 60 * 1000) return false
  const phase = elapsed % (60 * 60 * 1000)
  return phase >= 59 * 60 * 1000 || phase <= 60 * 1000
}

setInterval(() => {
  if (!Boolean(state.megaData?.AUTO_REFRESH_MARKET_DATA ?? true)) return
  if (state.processRunning || !shouldCheckFeedWindow()) return
  refreshAllRealmData({
    quiet: true,
    regionOverride: state.megaData?.WOW_REGION || "EU",
  })
}, 30 * 1000)

setInterval(() => {
  const realmView = document.querySelector('.view[data-view="realms"]')
  if (realmView?.classList.contains("active")) renderRealmUpdates()
  const vendorView = document.querySelector('.view[data-view="vendoring"]')
  if (vendorView?.classList.contains("active")) renderVendoringResults()
  const marketView = document.querySelector('.view[data-view="market"]')
  if (marketView?.classList.contains("active")) renderMarketScanResults()
}, 30000)

const clearAlertsBtn = getElement("clear-alerts-btn")
clearAlertsBtn?.addEventListener("click", () => {
  alertEmbedHistory.length = 0
  redrawAlertsStream()
})

const alertsStreamSearchInput = getElement("alerts-stream-search-input")
const alertsFindTypeSelect = getElement("alerts-find-type-filter")
alertsStreamSearchRaw = loadStoredAlertsSearchQuery()
if (alertsStreamSearchInput) {
  alertsStreamSearchInput.value = alertsStreamSearchRaw
  alertsStreamSearchInput.addEventListener("input", () => {
    alertsStreamSearchRaw = alertsStreamSearchInput.value
    setStoredAlertsSearchQuery(alertsStreamSearchRaw)
    redrawAlertsStream()
  })
}
alertsFindTypeSelect?.addEventListener("change", () => {
  alertsFindTypeFilter = alertsFindTypeSelect.value
  redrawAlertsStream()
})

getElement("alerts-download-csv-btn")?.addEventListener("click", () => {
  downloadUnifiedSheetAsCsv()
})

getElement("alerts-filter-hour-btn")?.addEventListener("click", () => {
  applyCurrentHourTimeFilter()
})

for (const m of ALERT_VIEW_MODES) {
  document.getElementById(`alerts-view-${m}`)?.addEventListener("click", () => {
    setAlertsViewMode(m)
  })
}

/**
 * Setup handlers for the Settings-page "Validate"/"Detect"/"Send Test" buttons
 */
function setupChannelTestButtons() {
  const validateBlizzardBtn = document.getElementById("validate-blizzard-btn")
  validateBlizzardBtn?.addEventListener("click", async () => {
    const clientId = (megaForm.WOW_CLIENT_ID.value || "").trim()
    const clientSecret = (megaForm.WOW_CLIENT_SECRET.value || "").trim()
    if (!clientId || !clientSecret) {
      showToast("Enter both WoW Client ID and Client Secret first.", "error")
      return
    }
    validateBlizzardBtn.disabled = true
    validateBlizzardBtn.textContent = "Validating..."
    try {
      const result = await window.aaa.validateBlizzardCredentials(
        clientId,
        clientSecret
      )
      if (result.valid) {
        showToast("Blizzard credentials are valid!", "success")
      } else {
        showToast(
          result.error || "Blizzard rejected these credentials.",
          "error"
        )
      }
    } finally {
      validateBlizzardBtn.disabled = false
      validateBlizzardBtn.textContent = "Validate"
    }
  })

  const detectChatIdBtn = document.getElementById("detect-telegram-chat-id-btn")
  detectChatIdBtn?.addEventListener("click", async () => {
    const botToken = (megaForm.TELEGRAM_BOT_TOKEN.value || "").trim()
    if (!botToken) {
      showToast("Enter your Telegram bot token first.", "error")
      return
    }
    detectChatIdBtn.disabled = true
    detectChatIdBtn.textContent = "Detecting..."
    try {
      const result = await window.aaa.detectTelegramChatId(botToken)
      if (result.chatId) {
        megaForm.TELEGRAM_CHAT_ID.value = result.chatId
        showToast(`Found chat ID: ${result.chatId}`, "success")
      } else if (result.error) {
        showToast(result.error, "error")
      } else {
        showToast(
          "No messages found yet. Send your bot a message in Telegram first, then try again.",
          "error"
        )
      }
    } finally {
      detectChatIdBtn.disabled = false
      detectChatIdBtn.textContent = "Detect"
    }
  })

  const testTelegramBtn = document.getElementById("test-telegram-btn")
  testTelegramBtn?.addEventListener("click", async () => {
    const botToken = (megaForm.TELEGRAM_BOT_TOKEN.value || "").trim()
    const chatId = (megaForm.TELEGRAM_CHAT_ID.value || "").trim()
    if (!botToken || !chatId) {
      showToast("Enter both Telegram bot token and chat ID first.", "error")
      return
    }
    testTelegramBtn.disabled = true
    testTelegramBtn.textContent = "Sending..."
    try {
      const result = await window.aaa.sendTelegramTest(botToken, chatId)
      if (result.success) {
        showToast("Test message sent, check Telegram!", "success")
      } else {
        showToast(result.error || "Failed to send test message.", "error")
      }
    } finally {
      testTelegramBtn.disabled = false
      testTelegramBtn.textContent = "Send Test"
    }
  })
}

/* ------------------------------------------------------------------ *
 * Onboarding / Setup Wizard
 * ------------------------------------------------------------------ */
const ONBOARDING_STEPS = [
  "welcome",
  "blizzard",
  "telegram",
  "region",
  "item",
  "finish",
]
let onboardingStepIndex = 0

function onboardingEl(id) {
  return document.getElementById(id)
}

function setOnboardingStatus(step, message, type) {
  const el = onboardingEl(
    step === "blizzard" ? "ob-blizzard-status" : "ob-telegram-status"
  )
  if (!el) return
  el.textContent = message
  el.className = `onboarding-status ${type || ""}`
}

function renderOnboardingIndicator() {
  const indicator = onboardingEl("onboarding-steps-indicator")
  if (!indicator) return
  indicator.innerHTML = ""
  ONBOARDING_STEPS.forEach((_, i) => {
    const dot = document.createElement("div")
    dot.className = "dot"
    if (i < onboardingStepIndex) dot.classList.add("done")
    if (i === onboardingStepIndex) dot.classList.add("active")
    indicator.appendChild(dot)
  })
}

function showOnboardingStep(index) {
  onboardingStepIndex = Math.max(
    0,
    Math.min(ONBOARDING_STEPS.length - 1, index)
  )
  const current = ONBOARDING_STEPS[onboardingStepIndex]
  document.querySelectorAll(".onboarding-step").forEach((el) => {
    el.style.display = el.dataset.step === current ? "flex" : "none"
  })
  renderOnboardingIndicator()
  const backBtn = onboardingEl("ob-back-btn")
  const nextBtn = onboardingEl("ob-next-btn")
  if (backBtn) backBtn.disabled = onboardingStepIndex === 0
  if (nextBtn) {
    nextBtn.textContent = current === "finish" ? "Save & Finish" : "Next"
  }
}

function prefillOnboardingFromState() {
  const fields = {
    "ob-client-id": state.megaData.WOW_CLIENT_ID || "",
    "ob-client-secret": state.megaData.WOW_CLIENT_SECRET || "",
    "ob-telegram-token": state.megaData.TELEGRAM_BOT_TOKEN || "",
    "ob-telegram-chat-id": state.megaData.TELEGRAM_CHAT_ID || "",
    "ob-region": state.megaData.WOW_REGION || "NA",
  }
  for (const [id, value] of Object.entries(fields)) {
    const el = onboardingEl(id)
    if (el) el.value = value
  }
  setOnboardingStatus("blizzard", "", "")
  setOnboardingStatus("telegram", "", "")
}

function openOnboarding() {
  const overlay = onboardingEl("onboarding-overlay")
  if (!overlay) return
  prefillOnboardingFromState()
  showOnboardingStep(0)
  overlay.style.display = "flex"
}

function closeOnboarding() {
  const overlay = onboardingEl("onboarding-overlay")
  if (overlay) overlay.style.display = "none"
}

function shouldAutoLaunchOnboarding() {
  return [
    state.megaData.WOW_CLIENT_ID,
    state.megaData.WOW_CLIENT_SECRET,
    state.megaData.TELEGRAM_BOT_TOKEN,
    state.megaData.TELEGRAM_CHAT_ID,
  ].every((value) => !String(value || "").trim())
}

async function onboardingValidateBlizzard() {
  const clientId = (onboardingEl("ob-client-id").value || "").trim()
  const clientSecret = (onboardingEl("ob-client-secret").value || "").trim()
  if (!clientId || !clientSecret) {
    setOnboardingStatus(
      "blizzard",
      "Enter both Client ID and Client Secret.",
      "error"
    )
    return
  }
  setOnboardingStatus("blizzard", "Validating...", "pending")
  const result = await window.aaa.validateBlizzardCredentials(
    clientId,
    clientSecret
  )
  if (result.valid) {
    setOnboardingStatus(
      "blizzard",
      "Blizzard credentials are valid!",
      "success"
    )
  } else {
    setOnboardingStatus(
      "blizzard",
      result.error || "Blizzard rejected these credentials.",
      "error"
    )
  }
}

async function onboardingDetectChatId() {
  const botToken = (onboardingEl("ob-telegram-token").value || "").trim()
  if (!botToken) {
    setOnboardingStatus("telegram", "Enter your bot token first.", "error")
    return
  }
  setOnboardingStatus("telegram", "Looking up your chat ID...", "pending")
  const result = await window.aaa.detectTelegramChatId(botToken)
  if (result.chatId) {
    onboardingEl("ob-telegram-chat-id").value = result.chatId
    setOnboardingStatus(
      "telegram",
      `Found chat ID: ${result.chatId}`,
      "success"
    )
  } else if (result.error) {
    setOnboardingStatus("telegram", result.error, "error")
  } else {
    setOnboardingStatus(
      "telegram",
      "No messages found yet. Send your bot a message in Telegram, then click Detect again.",
      "error"
    )
  }
}

async function onboardingTestTelegram() {
  const botToken = (onboardingEl("ob-telegram-token").value || "").trim()
  const chatId = (onboardingEl("ob-telegram-chat-id").value || "").trim()
  if (!botToken || !chatId) {
    setOnboardingStatus(
      "telegram",
      "Enter your bot token and chat ID first.",
      "error"
    )
    return
  }
  setOnboardingStatus("telegram", "Sending test message...", "pending")
  const result = await window.aaa.sendTelegramTest(botToken, chatId)
  if (result.success) {
    setOnboardingStatus(
      "telegram",
      "Test message sent, check Telegram!",
      "success"
    )
  } else {
    setOnboardingStatus(
      "telegram",
      result.error || "Failed to send test message.",
      "error"
    )
  }
}

async function finishOnboarding() {
  const clientId = (onboardingEl("ob-client-id").value || "").trim()
  const clientSecret = (onboardingEl("ob-client-secret").value || "").trim()
  const telegramToken = (onboardingEl("ob-telegram-token").value || "").trim()
  const telegramChatId = (
    onboardingEl("ob-telegram-chat-id").value || ""
  ).trim()
  const region = onboardingEl("ob-region").value
  const itemId = (onboardingEl("ob-item-id").value || "").trim()
  const itemPrice = (onboardingEl("ob-item-price").value || "").trim()

  if (megaForm.WOW_CLIENT_ID) megaForm.WOW_CLIENT_ID.value = clientId
  if (megaForm.WOW_CLIENT_SECRET)
    megaForm.WOW_CLIENT_SECRET.value = clientSecret
  if (megaForm.TELEGRAM_BOT_TOKEN)
    megaForm.TELEGRAM_BOT_TOKEN.value = telegramToken
  if (megaForm.TELEGRAM_CHAT_ID)
    megaForm.TELEGRAM_CHAT_ID.value = telegramChatId
  if (megaForm.WOW_REGION) megaForm.WOW_REGION.value = region
  if (megaForm.TELEGRAM_ALERTS_ENABLED) {
    megaForm.TELEGRAM_ALERTS_ENABLED.checked = Boolean(
      telegramToken && telegramChatId
    )
  }

  // The wizard validates Blizzard and Telegram itself via the Validate and
  // Send Test buttons, then saves the verified values directly.
  const saved = await saveMegaData(true)
  if (saved === false) {
    showToast("Could not save settings.", "error")
    return
  }

  if (itemId && itemPrice) {
    const updated = { ...state.desiredItems, [itemId]: Number(itemPrice) }
    state.desiredItems = await window.aaa.saveItems(updated)
    renderItemList()
  }

  closeOnboarding()
  showToast("Setup complete!", "success")
}

function setupOnboarding() {
  onboardingEl("open-onboarding-btn")?.addEventListener("click", openOnboarding)
  onboardingEl("onboarding-close-btn")?.addEventListener(
    "click",
    closeOnboarding
  )
  onboardingEl("ob-validate-blizzard-btn")?.addEventListener(
    "click",
    onboardingValidateBlizzard
  )
  onboardingEl("ob-detect-chat-id-btn")?.addEventListener(
    "click",
    onboardingDetectChatId
  )
  onboardingEl("ob-test-telegram-btn")?.addEventListener(
    "click",
    onboardingTestTelegram
  )
  onboardingEl("ob-back-btn")?.addEventListener("click", () => {
    showOnboardingStep(onboardingStepIndex - 1)
  })
  onboardingEl("ob-next-btn")?.addEventListener("click", async () => {
    const current = ONBOARDING_STEPS[onboardingStepIndex]
    if (current === "finish") {
      await finishOnboarding()
      return
    }
    showOnboardingStep(onboardingStepIndex + 1)
  })

  if (shouldAutoLaunchOnboarding()) {
    openOnboarding()
  }
}

window.addEventListener("DOMContentLoaded", async () => {
  appVersion = String((await window.aaa.getAppVersion()) || "unknown")
  const appVersionValue = getElement("app-version-value")
  if (appVersionValue) appVersionValue.textContent = appVersion
  setupSettingsTabs()
  syncAlertScenarioFieldVisibility()
  refreshAlertsViewToggleButtons()
  refreshAlertsSearchUi()
  await loadState()
  if (Boolean(state.megaData?.AUTO_REFRESH_MARKET_DATA ?? true)) {
    setTimeout(
      () =>
        refreshAllRealmData({
          quiet: true,
          regionOverride: state.megaData?.WOW_REGION || "EU",
        }),
      15000
    )
  }
  showView("market")
  updateNavigationButtons()
  checkForUpdates()
  setupSensitiveFieldToggles()
  setupChannelTestButtons()
  setupOnboarding()
  setupExtraAlertsDropdown()
  setupExcludeBreedsDropdown()
})

/**
 * Setup click handlers for extra alerts dropdown
 */
function setupExtraAlertsDropdown() {
  const trigger = document.getElementById("extra-alerts-trigger")
  const dropdown = document.getElementById("extra-alerts-dropdown")
  if (!trigger || !dropdown) return

  // Toggle dropdown on button click
  trigger.addEventListener("click", (e) => {
    e.stopPropagation()
    const isOpen = dropdown.style.display !== "none"
    dropdown.style.display = isOpen ? "none" : "block"
  })

  // Close dropdown when clicking outside
  document.addEventListener("click", (e) => {
    if (!trigger.contains(e.target) && !dropdown.contains(e.target)) {
      dropdown.style.display = "none"
    }
  })
}

/**
 * Render exclude breeds checkboxes (only the recommended breed IDs)
 */
function renderExcludeBreeds(excludeBreedsValue) {
  const list = document.getElementById("exclude-breeds-list")
  const display = document.getElementById("exclude-breeds-display")
  if (!list || !display) return

  // Only these breed IDs are available (from tooltip recommendation)
  const availableBreedIds = [2, 3, 7, 8, 9, 10, 11, 13, 17, 18, 19, 20, 21, 22]

  // Parse the comma-separated string, default to empty array if invalid
  let selectedBreeds = []
  if (excludeBreedsValue && excludeBreedsValue.trim()) {
    try {
      selectedBreeds = excludeBreedsValue
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => !isNaN(n) && availableBreedIds.includes(n))
    } catch {
      selectedBreeds = []
    }
  }

  // Update display text
  if (selectedBreeds.length === 0) {
    display.textContent = "Select breed IDs..."
  } else {
    const sorted = [...selectedBreeds].sort((a, b) => a - b)
    if (sorted.length <= 5) {
      display.textContent = sorted.join(", ")
    } else {
      display.textContent = `${sorted.length} breeds selected`
    }
  }

  // Clear list
  list.innerHTML = ""

  // Create checkboxes only for available breed IDs
  for (const breedId of availableBreedIds) {
    const label = document.createElement("label")
    label.className = "exclude-breed-checkbox"

    const checkbox = document.createElement("input")
    checkbox.type = "checkbox"
    checkbox.value = breedId
    checkbox.name = `exclude_breed_${breedId}`
    checkbox.checked = selectedBreeds.includes(breedId)
    checkbox.addEventListener("change", () => {
      updateExcludeBreedsDisplay()
    })

    const span = document.createElement("span")
    span.textContent = breedId

    label.appendChild(checkbox)
    label.appendChild(span)
    list.appendChild(label)
  }
}

/**
 * Update the display text for exclude breeds dropdown
 */
function updateExcludeBreedsDisplay() {
  const display = document.getElementById("exclude-breeds-display")
  if (!display) return

  const selectedBreeds = readExcludeBreedsArray()
  if (selectedBreeds.length === 0) {
    display.textContent = "Select breed IDs..."
  } else {
    const sorted = [...selectedBreeds].sort((a, b) => a - b)
    if (sorted.length <= 5) {
      display.textContent = sorted.join(", ")
    } else {
      display.textContent = `${sorted.length} breeds selected`
    }
  }
}

/**
 * Read exclude breeds checkboxes and return as array of numbers
 */
function readExcludeBreedsArray() {
  const list = document.getElementById("exclude-breeds-list")
  if (!list) return []

  // Only these breed IDs are available (from tooltip recommendation)
  const availableBreedIds = [2, 3, 7, 8, 9, 10, 11, 13, 17, 18, 19, 20, 21, 22]

  const selectedBreeds = []
  const checkboxes = list.querySelectorAll('input[type="checkbox"]:checked')
  for (const checkbox of checkboxes) {
    const value = Number(checkbox.value)
    if (!isNaN(value) && availableBreedIds.includes(value)) {
      selectedBreeds.push(value)
    }
  }

  return selectedBreeds
}

/**
 * Setup click handlers for exclude breeds dropdown
 */
function setupExcludeBreedsDropdown() {
  const trigger = document.getElementById("exclude-breeds-trigger")
  const dropdown = document.getElementById("exclude-breeds-dropdown")
  if (!trigger || !dropdown) return

  // Toggle dropdown on button click
  trigger.addEventListener("click", (e) => {
    e.stopPropagation()
    const isOpen = dropdown.style.display !== "none"
    dropdown.style.display = isOpen ? "none" : "block"
  })

  // Close dropdown when clicking outside
  document.addEventListener("click", (e) => {
    if (!trigger.contains(e.target) && !dropdown.contains(e.target)) {
      dropdown.style.display = "none"
    }
  })
}

/**
 * Setup show/hide toggles for sensitive input fields
 */
function setupSensitiveFieldToggles() {
  const showButtons = document.querySelectorAll(".show-sensitive-btn")
  showButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const fieldName = btn.getAttribute("data-field")
      const input = document.querySelector(`input[name="${fieldName}"]`)
      if (!input) return

      const isPassword = input.type === "password"
      input.type = isPassword ? "text" : "password"
      btn.textContent = isPassword ? "Hide" : "Show"
      btn.title = isPassword ? "Hide value" : "Show value"
    })
  })
}

/**
 * Check for app updates and display notification
 */
async function checkForUpdates() {
  try {
    const result = await window.aaa.checkForUpdates()
    const updateNotification = document.getElementById("update-notification")
    const updateContent = document.getElementById("update-content")

    if (!updateNotification || !updateContent) return

    // Clear existing content
    updateContent.textContent = ""

    if (result.hasUpdate && result.latestVersion) {
      // Show new version available message
      const link = document.createElement("a")
      link.href =
        "https://github.com/ff14-advanced-market-search/AzerothAuctionAssassin/releases/latest"
      link.target = "_blank"
      link.rel = "noopener noreferrer"
      link.className = "update-link"

      const icon = document.createElement("span")
      icon.className = "update-icon"
      icon.textContent = "🆕"

      const text = document.createElement("span")
      text.className = "update-text"
      text.textContent = "New version available: "

      const version = document.createElement("span")
      version.className = "update-version"
      version.textContent = result.latestVersion

      text.appendChild(version)
      link.appendChild(icon)
      link.appendChild(text)
      updateContent.appendChild(link)

      updateNotification.style.display = "block"
      updateNotification.className = "update-notification update-available"
    } else if (!result.error) {
      // Show up to date message
      const div = document.createElement("div")
      div.className = "update-link"

      const icon = document.createElement("span")
      icon.className = "update-icon"
      icon.textContent = "✓"

      const text = document.createElement("span")
      text.className = "update-text"
      text.textContent = `You are up to date (version ${result.currentVersion})`

      div.appendChild(icon)
      div.appendChild(text)
      updateContent.appendChild(div)

      updateNotification.style.display = "block"
      updateNotification.className = "update-notification update-current"
    }
  } catch (err) {
    // Silently fail - don't show errors for update checks
    console.error("Failed to check for updates:", err)
  }
}
