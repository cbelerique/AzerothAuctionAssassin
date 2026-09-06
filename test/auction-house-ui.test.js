/* eslint-env node */

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.resolve(__dirname, "..")
const html = fs.readFileSync(path.join(root, "node-ui/index.html"), "utf8")
const css = fs.readFileSync(path.join(root, "node-ui/styles.css"), "utf8")
const renderer = fs.readFileSync(path.join(root, "node-ui/renderer.js"), "utf8")

assert.match(html, /class="ah-command-bar"/)
assert.match(
  html,
  /class="nav-btn active" data-view-target="market"[\s\S]*?Auction House/
)
assert.match(html, /class="card span-2 view active" data-view="market"/)
assert.doesNotMatch(html, /data-view-target="home"|data-view="home"/)
assert.match(html, /id="reload-btn"/)
assert.match(html, /id="debug-scan-btn"/)
assert.match(html, /id="open-realm-manager"/)
assert.match(html, /id="realm-management-drawer"[\s\S]*?hidden/)
assert.doesNotMatch(html, />\s*(?:Discord|Guides|Website)\s*</i)
assert.match(html, /id="ah-open-filters"/)
assert.match(html, /id="ah-open-lists"/)
assert.match(html, /id="ah-list-selector"[\s\S]*?hidden/)
assert.match(html, /id="ah-select-all-lists"/)
assert.match(html, /id="ah-clear-all-lists"/)
assert.match(html, /id="ah-apply-lists"/)
const filterDrawer = html.slice(
  html.indexOf('id="ah-filter-drawer"'),
  html.indexOf('<div class="ah-results-panel">')
)
assert.doesNotMatch(filterDrawer, /id="ah-list-checkboxes"/)
assert.match(html, /id="ah-manage-rules"/)
assert.match(html, /data-ah-list-editor-tab="items"/)
assert.match(html, /data-ah-list-editor-tab="add"/)
assert.match(html, /data-ah-list-editor-tab="import"/)
assert.match(html, /id="ah-import-group-form"/)
assert.match(
  html,
  /id="ah-import-source"[\s\S]*?TradeSkillMaster[\s\S]*?Auctionator/
)
assert.match(html, /id="ah-import-destination"/)
assert.match(renderer, /parseShoppingListImport/)
assert.match(html, /id="ah-filter-drawer"[\s\S]*?hidden/)
assert.match(html, /id="ah-list-manager"[\s\S]*?hidden/)
assert.match(html, /id="ah-rules-drawer"[\s\S]*?hidden/)
assert.doesNotMatch(html, /class="ah-mode[^"]*"[^>]*>\s*<small>/)
assert.match(css, /\.ah-drawer\s*{[\s\S]*?position:\s*fixed/)
assert.match(css, /\.ah-table-wrap\s*{[\s\S]*?overflow:\s*auto/)
assert.match(css, /body:has\(\.view\[data-view="market"\]\.active\)/)
assert.match(renderer, /label: "Type \/ Subtype"/)
assert.match(renderer, /label: "iLvl"/)
assert.match(renderer, /label: "QTY"/)
assert.match(renderer, /label: "Item Name"/)
assert.match(renderer, /label: "Vendor Buy"/)
assert.match(renderer, /defaultDirection: "desc"/)
assert.match(renderer, /aaa\.auctionHouseView\.v2/)
assert.match(renderer, /selectedListIds: ahMode === "market"/)
assert.match(renderer, /field\.hidden = scope !== "common" && scope !== ahMode/)
assert.match(renderer, /Low:[\s\S]*\\nMean:[\s\S]*\\nMedian:[\s\S]*\\nHigh:/)

const vendorColumnStart = renderer.indexOf(
  'if (ahMode === "vendor") {\n    return [',
  renderer.indexOf("function ahResultColumns")
)
const vendorColumnEnd = renderer.indexOf(
  "  const columns = [",
  vendorColumnStart
)
assert.notEqual(vendorColumnStart, -1)
assert.notEqual(vendorColumnEnd, -1)
const vendorColumns = renderer.slice(vendorColumnStart, vendorColumnEnd)
assert.deepEqual(
  Array.from(vendorColumns.matchAll(/label: "([^"]+)"/g), (match) => match[1]),
  ["Item Name", "Buy Out", "Vendor Buy", "QTY", "Profit"]
)
assert.doesNotMatch(vendorColumns, /TSM|sale rate|Auction age|Data age/)
assert.match(vendorColumns, /key: "quantity",[\s\S]*?defaultDirection: "desc"/)

const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g), (match) => match[1])
assert.equal(new Set(ids).size, ids.length, "HTML IDs must stay unique")

console.log("Auction House UI tests passed")
