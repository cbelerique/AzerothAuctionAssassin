const REGION_CONFIGS = {
  NA: { host: "us", namespace: "dynamic-us", locale: "en_US" },
  EU: { host: "eu", namespace: "dynamic-eu", locale: "en_GB" },
  NACLASSIC: {
    host: "us",
    namespace: "dynamic-classic-us",
    locale: "en_US",
    classic: true,
  },
  EUCLASSIC: {
    host: "eu",
    namespace: "dynamic-classic-eu",
    locale: "en_GB",
    classic: true,
  },
  NASODCLASSIC: {
    host: "us",
    namespace: "dynamic-classic1x-us",
    locale: "en_US",
    classic: true,
  },
  EUSODCLASSIC: {
    host: "eu",
    namespace: "dynamic-classic1x-eu",
    locale: "en_GB",
    classic: true,
  },
}

const RETAIL_COMMODITY_IDS = { NA: -1, EU: -2 }

function resolveAuctionSource({
  region,
  connectedRealmId,
  realmName,
  faction,
}) {
  const normalizedRegion = String(region || "").toUpperCase()
  const regionConfig = REGION_CONFIGS[normalizedRegion]
  const id = Number(connectedRealmId)
  if (!regionConfig || !Number.isSafeInteger(id)) return null

  const isCommodity = RETAIL_COMMODITY_IDS[normalizedRegion] === id
  if (id <= 0 && !isCommodity) return null

  const normalizedFaction = String(faction || "all").toLowerCase()
  let suffixes = [""]
  if (regionConfig.classic) {
    const factionSuffix = {
      alliance: "/2",
      horde: "/6",
      "booty bay": "/7",
    }[normalizedFaction]
    suffixes = factionSuffix ? [factionSuffix] : ["/2", "/6", "/7"]
  }

  const displayName = isCommodity
    ? `${normalizedRegion} Commodities`
    : String(realmName || id)
  return {
    ...regionConfig,
    region: normalizedRegion,
    id,
    isCommodity,
    displayName,
    suffixes,
    tableName: isCommodity
      ? `${normalizedRegion}_retail_commodityListings`
      : `${id}_singleMinPrices`,
  }
}

function auctionSourceUrl(source, suffix = "") {
  const params = new URLSearchParams({
    namespace: source.namespace,
    locale: source.locale,
  })
  const path = source.isCommodity
    ? "/data/wow/auctions/commodities"
    : `/data/wow/connected-realm/${source.id}/auctions${suffix}`
  return `https://${source.host}.api.blizzard.com${path}?${params}`
}

function commoditySourceForRegion(region) {
  const normalizedRegion = String(region || "").toUpperCase()
  const id = RETAIL_COMMODITY_IDS[normalizedRegion]
  return id == null ? null : { id, name: `${normalizedRegion} Commodities` }
}

module.exports = {
  auctionSourceUrl,
  commoditySourceForRegion,
  resolveAuctionSource,
}
