/* eslint-env node */

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.resolve(__dirname, "..")
const html = fs.readFileSync(path.join(root, "node-ui/index.html"), "utf8")
const css = fs.readFileSync(path.join(root, "node-ui/styles.css"), "utf8")

assert.match(html, /class="ah-command-bar"/)
assert.match(html, /id="ah-open-filters"/)
assert.match(html, /id="ah-open-lists"/)
assert.match(html, /id="ah-manage-rules"/)
assert.match(html, /id="ah-filter-drawer"[\s\S]*?hidden/)
assert.match(html, /id="ah-list-manager"[\s\S]*?hidden/)
assert.match(html, /id="ah-rules-drawer"[\s\S]*?hidden/)
assert.doesNotMatch(html, /class="ah-mode[^"]*"[^>]*>\s*<small>/)
assert.match(css, /\.ah-drawer\s*{[\s\S]*?position:\s*fixed/)
assert.match(css, /\.ah-table-wrap\s*{[\s\S]*?overflow:\s*auto/)
assert.match(css, /body:has\(\.view\[data-view="market"\]\.active\)/)

const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g), (match) => match[1])
assert.equal(new Set(ids).size, ids.length, "HTML IDs must stay unique")

console.log("Auction House UI tests passed")
