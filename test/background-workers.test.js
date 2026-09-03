/* eslint-env node */

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { Worker } = require("node:worker_threads")

const workerPath = path.resolve(__dirname, "../node-ui/data-worker.js")

function runWorker(task, payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: { task, payload } })
    worker.on("message", (message) => {
      if (message.type === "result") resolve(message.result)
      else if (message.type === "error") reject(new Error(message.error))
    })
    worker.on("error", reject)
  })
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-worker-test-"))
  const dataDir = path.join(root, "data")
  const staticDir = path.join(root, "static")
  const auctionDir = path.join(dataDir, "realm-auctions")
  fs.mkdirSync(auctionDir, { recursive: true })
  fs.mkdirSync(staticDir, { recursive: true })
  fs.writeFileSync(
    path.join(staticDir, "item_names.json"),
    JSON.stringify({ 100: "Worker Sword" })
  )
  fs.writeFileSync(path.join(staticDir, "ilvl_items.json"), "{}")
  fs.writeFileSync(
    path.join(auctionDir, "NA-1.json"),
    JSON.stringify({
      pulledAt: "2026-09-03T12:00:00Z",
      auctions: [{ id: 1, item: { id: 100 }, buyout: 10000, quantity: 1 }],
    })
  )

  try {
    const browse = await runWorker("browse-current-market", {
      region: "NA",
      realms: { Alpha: 1 },
      dataDir,
      staticDir,
      limit: 10,
    })
    assert.equal(browse.rows[0].itemName, "Worker Sword")
    assert.equal(browse.rows[0].low, 10000)

    const archivePath = path.join(root, "new-auctions.json")
    fs.writeFileSync(
      archivePath,
      JSON.stringify({
        auctions: [
          { id: 1, item: { id: 100 }, buyout: 10000, quantity: 1 },
          { id: 2, item: { id: 100 }, buyout: 9000, quantity: 1 },
        ],
      })
    )
    const finalized = await runWorker("finalize-realm-auctions", {
      archivePaths: [archivePath],
      cachePath: path.join(auctionDir, "NA-1.json"),
      historyPath: path.join(dataDir, "realm-sale-history.json"),
      region: "NA",
      connectedRealmId: 1,
      realmNames: ["Alpha"],
      retrievedAt: "2026-09-03T13:00:00Z",
      lastModified: "Thu, 03 Sep 2026 13:00:00 GMT",
    })
    assert.equal(finalized.auctionCount, 2)
    const metadata = JSON.parse(
      fs.readFileSync(path.join(auctionDir, "NA-1.json.meta.json"), "utf8")
    )
    assert.equal(metadata.auctionCount, 2)
    const refreshed = JSON.parse(
      fs.readFileSync(path.join(auctionDir, "NA-1.json"), "utf8")
    )
    assert.equal(
      refreshed.auctions[1].aaa_first_seen_at,
      "2026-09-03T13:00:00Z"
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main()
  .then(() => console.log("Background worker tests passed"))
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
