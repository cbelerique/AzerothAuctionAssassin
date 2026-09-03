#!/usr/bin/env node

const fs = require("node:fs")
const https = require("node:https")
const path = require("node:path")

const API_HOSTS = {
  us: "https://us.api.blizzard.com",
  eu: "https://eu.api.blizzard.com",
  kr: "https://kr.api.blizzard.com",
  tw: "https://tw.api.blizzard.com",
}

const region = String(process.env.BLIZZARD_REGION || "us").toLowerCase()
const clientId = process.env.BLIZZARD_CLIENT_ID
const clientSecret = process.env.BLIZZARD_CLIENT_SECRET
const apiHost = API_HOSTS[region]
const outputPath = path.resolve(
  process.env.VENDOR_PRICE_OUTPUT ||
    path.join(__dirname, "..", "StaticData", "vendor_prices.json")
)
const checkpointPath = `${outputPath}.checkpoint.json`

if (!clientId || !clientSecret) {
  console.error(
    "Set BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET before running this script."
  )
  process.exit(1)
}

if (!apiHost) {
  console.error(`Unsupported BLIZZARD_REGION: ${region}`)
  process.exit(1)
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, options, (response) => {
      const chunks = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => {
        resolve({
          status: response.statusCode || 0,
          ok:
            response.statusCode !== undefined &&
            response.statusCode >= 200 &&
            response.statusCode < 300,
          text: Buffer.concat(chunks).toString("utf8"),
        })
      })
    })
    request.setTimeout(30000, () =>
      request.destroy(new Error("Blizzard request timed out after 30 seconds"))
    )
    request.on("error", reject)
    if (options.body) request.write(options.body)
    request.end()
  })
}

function writeJsonAtomic(filename, data) {
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  const temporaryPath = `${filename}.tmp`
  const contents = `${JSON.stringify(data, null, 2)}\n`
  fs.writeFileSync(temporaryPath, contents)

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      fs.renameSync(temporaryPath, filename)
      return
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error
      if (attempt < 8) sleepSync(attempt * 250)
    }
  }

  // OneDrive can hold the destination open long enough to prevent an atomic
  // rename. A direct overwrite is less atomic but preserves forward progress;
  // the valid .tmp copy remains available if this write is interrupted.
  fs.writeFileSync(filename, contents)
  try {
    fs.unlinkSync(temporaryPath)
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`Could not remove temporary checkpoint: ${error.message}`)
    }
  }
}

function loadCheckpoint() {
  const candidates = [checkpointPath, `${checkpointPath}.tmp`]
    .filter((filename) => fs.existsSync(filename))
    .map((filename) => {
      try {
        return JSON.parse(fs.readFileSync(filename, "utf8"))
      } catch (error) {
        console.warn(
          `Ignoring invalid checkpoint ${filename}: ${error.message}`
        )
        return null
      }
    })
    .filter(Boolean)

  if (candidates.length === 0) {
    return { nextItemId: 1, prices: {} }
  }

  const checkpoint = candidates.reduce((newest, candidate) =>
    Number(candidate.nextItemId) > Number(newest.nextItemId)
      ? candidate
      : newest
  )
  return {
    nextItemId: Number(checkpoint.nextItemId) || 1,
    prices: checkpoint.prices || {},
  }
}

async function getAccessToken() {
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString(
    "base64"
  )
  const body = "grant_type=client_credentials"
  const response = await request("https://oauth.battle.net/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": Buffer.byteLength(body),
    },
    body,
  })

  if (!response.ok) {
    throw new Error(
      `Blizzard OAuth failed (${response.status}): ${response.text}`
    )
  }

  return JSON.parse(response.text).access_token
}

async function fetchBatch(accessToken, minimumItemId) {
  const query = new URLSearchParams({
    namespace: `static-${region}`,
    locale: "en_US",
    // Blizzard's current search parser requires both ends of a UINT32 range.
    // Ordering by ID makes each capped response act like a cursor batch.
    id: `[${minimumItemId},4294967295]`,
    orderby: "id",
    _page: "1",
    _pageSize: "1000",
  })
  const response = await request(`${apiHost}/data/wow/search/item?${query}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!response.ok) {
    const error = new Error(
      `Item search failed (${response.status}): ${response.text}`
    )
    error.status = response.status
    throw error
  }

  return JSON.parse(response.text)
}

async function main() {
  const checkpoint = loadCheckpoint()
  let accessToken = await getAccessToken()
  let batchNumber = 0

  console.log(`Starting at item ID ${checkpoint.nextItemId}`)
  console.log(`Output: ${outputPath}`)

  while (true) {
    let response
    try {
      response = await fetchBatch(accessToken, checkpoint.nextItemId)
    } catch (error) {
      if (error.status === 401) {
        accessToken = await getAccessToken()
        response = await fetchBatch(accessToken, checkpoint.nextItemId)
      } else {
        throw error
      }
    }

    const results = Array.isArray(response.results) ? response.results : []
    if (results.length === 0) break

    const firstItemId = Number(results[0]?.data?.id)
    if (firstItemId < checkpoint.nextItemId) {
      throw new Error(
        `Blizzard ignored the ID filter: requested ${checkpoint.nextItemId}, received ${firstItemId}`
      )
    }

    for (const result of results) {
      const itemId = Number(result?.data?.id)
      const sellPrice = Number(result?.data?.sell_price)
      if (Number.isInteger(itemId) && sellPrice > 0) {
        checkpoint.prices[itemId] = sellPrice
      }
    }

    const lastItemId = Number(results.at(-1)?.data?.id)
    if (!Number.isInteger(lastItemId) || lastItemId < checkpoint.nextItemId) {
      throw new Error("Blizzard returned an invalid final item ID")
    }

    checkpoint.nextItemId = lastItemId + 1
    batchNumber += 1
    writeJsonAtomic(checkpointPath, checkpoint)
    console.log(
      `Batch ${batchNumber}: ${
        results.length
      } items through ID ${lastItemId}; ${
        Object.keys(checkpoint.prices).length
      } vendor prices saved`
    )

    // Be polite to the API and leave headroom for other scanner requests.
    await sleep(150)
  }

  writeJsonAtomic(outputPath, checkpoint.prices)
  console.log(
    `Finished: wrote ${
      Object.keys(checkpoint.prices).length
    } vendor prices to ${outputPath}`
  )
}

main().catch((error) => {
  console.error(error.stack || error.message || error)
  process.exitCode = 1
})
