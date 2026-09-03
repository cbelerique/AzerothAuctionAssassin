#!/usr/bin/env node

const fs = require("fs")
const https = require("https")
const path = require("path")

const region = String(process.env.BLIZZARD_REGION || "us").toLowerCase()
const token = String(process.env.BLIZZARD_ACCESS_TOKEN || "")
  .trim()
  .replace(/^Bearer\s+/i, "")
const namespace = `dynamic-${region}`
const locale = region === "us" ? "en_US" : "en_GB"
const outputDir = path.resolve(
  process.env.CONNECTED_REALMS_OUTPUT_DIR || "AzerothAuctionAssassinData"
)

if (!token) {
  console.error("BLIZZARD_ACCESS_TOKEN is required.")
  process.exit(1)
}

async function blizzardJson(url, attempts = 4) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await new Promise((resolve, reject) => {
      const request = https.get(url, {
        headers: { Authorization: `Bearer ${token}` },
      }, (incoming) => {
        const chunks = []
        incoming.on("data", (chunk) => chunks.push(chunk))
        incoming.on("end", () => resolve({
          status: incoming.statusCode || 0,
          headers: incoming.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }))
      })
      request.on("error", reject)
    })
    if (response.status >= 200 && response.status < 300) {
      return JSON.parse(response.body)
    }

    if ((response.status === 429 || response.status >= 500) && attempt < attempts) {
      const retryAfter = Number(response.headers["retry-after"]) || attempt
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000))
      continue
    }
    throw new Error(`Blizzard request failed (${response.status}): ${response.body.slice(0, 300)}`)
  }
}

function csvCell(value) {
  const text = String(value ?? "")
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

async function mapLimit(values, limit, worker) {
  const results = new Array(values.length)
  let next = 0
  async function run() {
    while (next < values.length) {
      const index = next
      next += 1
      results[index] = await worker(values[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, run))
  return results
}

async function main() {
  const query = new URLSearchParams({ namespace, locale })
  const indexUrl = `https://${region}.api.blizzard.com/data/wow/connected-realm/index?${query}`
  const index = await blizzardJson(indexUrl)
  const links = Array.isArray(index.connected_realms) ? index.connected_realms : []
  console.log(`Found ${links.length} distinct connected-realm markets; loading details...`)

  const markets = await mapLimit(links, 6, async ({ href }, indexNumber) => {
    const url = new URL(href)
    url.searchParams.set("namespace", namespace)
    url.searchParams.set("locale", locale)
    const detail = await blizzardJson(url.toString())
    if ((indexNumber + 1) % 10 === 0 || indexNumber + 1 === links.length) {
      console.log(`Loaded ${indexNumber + 1}/${links.length}`)
    }
    return {
      connectedRealmId: Number(detail.id),
      status: detail.status?.name || detail.status?.type || "",
      population: detail.population?.name || detail.population?.type || "",
      hasQueue: Boolean(detail.has_queue),
      realmCount: Array.isArray(detail.realms) ? detail.realms.length : 0,
      realms: (detail.realms || [])
        .map((realm) => ({
          id: Number(realm.id),
          name: realm.name || "",
          slug: realm.slug || "",
          category: realm.category || "",
          locale: realm.locale || "",
          timezone: realm.timezone || "",
          type: realm.type?.name || realm.type?.type || "",
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      auctionsUrl: detail.auctions?.href || "",
    }
  })

  markets.sort((a, b) => a.connectedRealmId - b.connectedRealmId)
  fs.mkdirSync(outputDir, { recursive: true })
  const jsonPath = path.join(outputDir, `${region}-connected-realm-markets.json`)
  const csvPath = path.join(outputDir, `${region}-connected-realm-markets.csv`)
  fs.writeFileSync(jsonPath, `${JSON.stringify(markets, null, 2)}\n`, "utf8")

  const headers = [
    "connected_realm_id",
    "population",
    "status",
    "has_queue",
    "realm_count",
    "realm_names",
    "realm_slugs",
    "auction_url",
  ]
  const rows = markets.map((market) => [
    market.connectedRealmId,
    market.population,
    market.status,
    market.hasQueue,
    market.realmCount,
    market.realms.map((realm) => realm.name).join(" | "),
    market.realms.map((realm) => realm.slug).join(" | "),
    market.auctionsUrl,
  ])
  fs.writeFileSync(
    csvPath,
    [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n",
    "utf8"
  )

  console.log(`Wrote ${markets.length} markets to:`)
  console.log(jsonPath)
  console.log(csvPath)
}

main().catch((error) => {
  console.error(error.message || String(error))
  process.exit(1)
})
