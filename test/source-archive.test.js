/* eslint-env node */

const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { archiveSource } = require("../node-ui/source-archive")

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-source-archive-"))
try {
  const options = {
    dataDir,
    category: ["blizzard-auctions", "NA", 1136],
    sourceName: "auctions",
    extension: ".json",
    content: '{"auctions":[]}',
    retrievedAt: "2026-09-01T18:30:00.123Z",
    metadata: { sourceUrl: "https://example.test/auctions" },
  }
  const first = archiveSource(options)
  const second = archiveSource(options)
  assert.notStrictEqual(first, second)
  assert.strictEqual(fs.readFileSync(first, "utf8"), options.content)
  const metadata = JSON.parse(fs.readFileSync(`${first}.meta.json`, "utf8"))
  assert.strictEqual(metadata.sourceUrl, options.metadata.sourceUrl)
  assert.strictEqual(metadata.retrievedAt, options.retrievedAt)
  assert.ok(first.includes(path.join("source-archive", "blizzard-auctions")))
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true })
}

console.log("Source archive tests passed")
