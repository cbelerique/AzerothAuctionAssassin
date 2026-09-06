/* eslint-env node, es6 */

const fs = require("fs")
const path = require("path")

const CACHE_SCHEMA_VERSION = 7
const AH_DEPOSIT_RATE = 0.6

function normalizeInteger(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.trunc(number) : null
}

function buildVendorInstanceSignature(auction) {
  const item = auction?.item || {}
  const itemID = normalizeInteger(item.id)
  if (!itemID || itemID <= 0) return null

  const bonuses = (Array.isArray(item.bonus_lists) ? item.bonus_lists : [])
    .map(normalizeInteger)
    .filter((value) => value !== null)
    .sort((a, b) => a - b)
  const modifiers = (Array.isArray(item.modifiers) ? item.modifiers : [])
    .map((modifier) => [
      normalizeInteger(modifier?.type),
      normalizeInteger(modifier?.value),
    ])
    .filter(([type, value]) => type !== null && value !== null)
    .sort(([typeA, valueA], [typeB, valueB]) =>
      typeA === typeB ? valueA - valueB : typeA - typeB
    )

  return `${itemID}|b:${bonuses.join(",")}|m:${modifiers
    .map(([type, value]) => `${type}:${value}`)
    .join(",")}`
}

function hasVariantPricing(auction) {
  const item = auction?.item || {}
  return Boolean(
    (Array.isArray(item.bonus_lists) && item.bonus_lists.length) ||
      (Array.isArray(item.modifiers) && item.modifiers.length)
  )
}

function hasStaticVendorPricingBonus(auction, bonusesById = {}) {
  return (auction?.item?.bonus_lists || []).some((id) => {
    const bonus = bonusesById?.[Number(id)]
    return (
      bonus?.serverside === true ||
      (bonus?.requiredLevelCurve != null &&
        Number(bonus.requiredLevelCurve.val) === 0)
    )
  })
}

function classifyAuctionVariant(auction, bonusesById = {}) {
  if (hasStaticVendorPricingBonus(auction, bonusesById)) return "static"
  let hasPricingOperation = false
  let hasUnsupportedPricingOperation = false
  const seen = new Set()
  const inspectBonus = (rawBonusID) => {
    const bonusID = Number(rawBonusID)
    if (!Number.isFinite(bonusID) || seen.has(bonusID)) return
    seen.add(bonusID)
    const bonus = bonusesById?.[bonusID]
    if (!bonus || typeof bonus !== "object") return
    if (bonus.applyBonusId != null) inspectBonus(bonus.applyBonusId)
    if (
      bonus.itemLevel != null ||
      bonus.levelOffset != null ||
      bonus.levelOffsetSecondary != null ||
      typeof bonus.level === "number"
    ) {
      hasPricingOperation = true
    }
    if (bonus.dropLevelCurve) {
      if (Number(bonus.dropLevelCurve.squishEra ?? 0) === 0) {
        hasUnsupportedPricingOperation = true
      } else {
        hasPricingOperation = true
      }
    }
    if (bonus.curveId != null || bonus.ilevel != null) {
      hasUnsupportedPricingOperation = true
    }
  }
  for (const bonusID of auction?.item?.bonus_lists || []) inspectBonus(bonusID)
  if (hasUnsupportedPricingOperation) return "unknown"
  return hasPricingOperation ? "calculate" : "static"
}

function resolveAuctionQuality(auction, bonusesById = {}) {
  let quality = null
  const seen = new Set()
  const inspectBonus = (rawBonusID) => {
    const bonusID = Number(rawBonusID)
    if (!Number.isFinite(bonusID) || seen.has(bonusID)) return
    seen.add(bonusID)
    const bonus = bonusesById?.[bonusID]
    if (!bonus || typeof bonus !== "object") return
    if (bonus.applyBonusId != null) inspectBonus(bonus.applyBonusId)
    const candidate = normalizeInteger(bonus.quality)
    if (candidate !== null) quality = candidate
  }
  for (const bonusID of auction?.item?.bonus_lists || []) inspectBonus(bonusID)
  return quality
}

function calculateFormulaVendorPrice(
  formula,
  auction,
  itemLevel,
  qualityOverride = null
) {
  const itemID = normalizeInteger(auction?.item?.id)
  const metadata = formula?.items?.[itemID]
  if (!metadata || !Number.isInteger(itemLevel) || itemLevel < 0) return null

  const [
    classID,
    subclassID,
    rawInventoryType,
    quality,
    vendorStackCount,
    variance,
    random,
    staticSellPrice,
    flags2,
  ] = metadata
  if ((Number(flags2) & 0x00004000) !== 0) return Number(staticSellPrice)

  const base = formula.itemPriceBase?.[itemLevel]
  const effectiveQuality = Number.isInteger(qualityOverride)
    ? qualityOverride
    : Number(quality)
  const qualityFactor = formula.quality?.[effectiveQuality + 1]?.[0]
  if (!base || !Number.isFinite(Number(qualityFactor))) return null

  let inventoryType = Number(rawInventoryType)
  if (inventoryType === 20) inventoryType = 5
  const weaponInventoryTypes = new Set([13, 17, 21, 22, 15, 25, 26])
  const baseFactor = Number(
    base[weaponInventoryTypes.has(inventoryType) ? 1 : 0]
  )
  const weaponTypeByInventory = {
    21: 1,
    22: 2,
    13: 3,
    17: 4,
    15: 5,
    26: 5,
    28: 5,
  }
  let typeFactor = null
  if (weaponTypeByInventory[inventoryType]) {
    typeFactor = formula.weapon?.[weaponTypeByInventory[inventoryType]]?.[0]
  } else if (inventoryType === 14) {
    typeFactor = formula.shield?.[2]?.[0]
  } else {
    const armor = formula.armor?.[inventoryType]
    if (armor) {
      const armorIndex =
        subclassID <= 1
          ? 0
          : subclassID === 2
          ? 1
          : subclassID === 3
          ? 2
          : subclassID === 4
          ? 3
          : 0
      typeFactor = armor[armorIndex]
    }
  }
  const classModifier = Number(formula.classModifier?.[classID])
  if (
    !Number.isFinite(baseFactor) ||
    !Number.isFinite(Number(typeFactor)) ||
    !Number.isFinite(classModifier)
  ) {
    return null
  }

  const buyPrice = Math.trunc(
    Number(variance) *
      Number(typeFactor) *
      baseFactor *
      Number(qualityFactor) *
      Number(random)
  )
  const sellPrice = Math.trunc(
    (buyPrice * classModifier) / Math.max(1, Number(vendorStackCount) || 1)
  )
  return Number.isSafeInteger(sellPrice) && sellPrice >= 0 ? sellPrice : null
}

function calculateVendorProfit(vendorUnitPrice, quantity, totalPurchase) {
  const unitPrice = normalizeInteger(vendorUnitPrice)
  const itemQuantity = Math.max(1, normalizeInteger(quantity) || 1)
  const purchase = normalizeInteger(totalPurchase)
  if (
    unitPrice === null ||
    unitPrice < 0 ||
    purchase === null ||
    purchase < 0
  ) {
    return null
  }

  const totalVendorValue = unitPrice * itemQuantity
  // The configured 48-hour AH deposit is 60% of what the NPC vendor pays. It
  // is reference data for AH resale calculations; vendor flips do not incur it.
  const totalDeposit = Math.ceil(totalVendorValue * AH_DEPOSIT_RATE)
  const totalProfit = totalVendorValue - purchase
  return {
    depositRate: AH_DEPOSIT_RATE,
    totalDeposit,
    totalProfit,
    totalVendorValue,
    unitProfit: Math.floor(totalProfit / itemQuantity),
  }
}

class VendorPriceService {
  constructor({
    basePrices = {},
    formula = {},
    cachePath,
    cacheDataVersion = "unknown",
    resolveItemLevel,
    resolveVendorPriceItemLevel,
    classifyVariant,
    resolveQuality,
  }) {
    this.basePrices = basePrices
    this.formula = formula
    this.cachePath = cachePath
    this.cacheDataVersion = String(cacheDataVersion)
    this.resolveItemLevel = resolveItemLevel
    this.resolveVendorPriceItemLevel = resolveVendorPriceItemLevel
    this.classifyVariant = classifyVariant
    this.resolveQuality = resolveQuality
    this.cache = {}
    this.dirty = false
    this.load()
  }

  load() {
    if (!this.cachePath) return
    try {
      const payload = JSON.parse(fs.readFileSync(this.cachePath, "utf8"))
      if (
        payload?.schemaVersion === CACHE_SCHEMA_VERSION &&
        payload?.dataVersion === this.cacheDataVersion &&
        payload.entries &&
        typeof payload.entries === "object"
      ) {
        this.cache = payload.entries
      }
    } catch (error) {
      if (error?.code !== "ENOENT") this.cache = {}
    }
  }

  getPrice(auction) {
    return this.getQuote(auction).price
  }

  getQuote(auction) {
    const itemID = normalizeInteger(auction?.item?.id)
    const basePrice = itemID ? this.basePrices[itemID] : undefined
    if (basePrice === undefined) {
      return { price: null, source: "unknown", reason: "missing-base-price" }
    }
    if (!hasVariantPricing(auction)) {
      return { price: Number(basePrice), source: "static", itemLevel: null }
    }

    const variantMode = this.classifyVariant?.(auction) || "calculate"
    if (variantMode === "static") {
      return {
        price: Number(basePrice),
        source: "static",
        itemLevel: this.resolveItemLevel?.(auction) ?? null,
        signature: buildVendorInstanceSignature(auction),
        reason: "non-pricing-variant",
      }
    }
    if (variantMode !== "calculate") {
      return {
        price: null,
        source: "unknown",
        reason: "unsupported-scaling-era",
      }
    }

    const signature = buildVendorInstanceSignature(auction)
    if (!signature) {
      return { price: null, source: "unknown", reason: "invalid-instance" }
    }
    const cached = this.cache[signature]
    if (Number.isSafeInteger(cached?.price) && cached.price >= 0) {
      return {
        price: cached.price,
        source: "persistent-cache",
        itemLevel: cached.itemLevel,
        signature,
      }
    }

    const itemLevel = this.resolveItemLevel?.(auction)
    const priceItemLevel = this.resolveVendorPriceItemLevel
      ? this.resolveVendorPriceItemLevel(auction, itemLevel)
      : itemLevel
    const quality = this.resolveQuality?.(auction)
    const price = calculateFormulaVendorPrice(
      this.formula,
      auction,
      priceItemLevel,
      quality
    )
    if (price === null) {
      return {
        price: null,
        source: "unknown",
        reason: "unresolved-variant",
        itemLevel,
        signature,
      }
    }
    this.cache[signature] = { price, itemLevel, priceItemLevel, quality }
    this.dirty = true
    return { price, source: "calculated", itemLevel, quality, signature }
  }

  flush() {
    if (!this.dirty || !this.cachePath) return
    fs.mkdirSync(path.dirname(this.cachePath), { recursive: true })
    const tempPath = `${this.cachePath}.tmp`
    fs.writeFileSync(
      tempPath,
      JSON.stringify({
        schemaVersion: CACHE_SCHEMA_VERSION,
        dataVersion: this.cacheDataVersion,
        updatedAt: new Date().toISOString(),
        entries: this.cache,
      })
    )
    fs.renameSync(tempPath, this.cachePath)
    this.dirty = false
  }
}

module.exports = {
  AH_DEPOSIT_RATE,
  CACHE_SCHEMA_VERSION,
  VendorPriceService,
  buildVendorInstanceSignature,
  calculateFormulaVendorPrice,
  calculateVendorProfit,
  classifyAuctionVariant,
  hasStaticVendorPricingBonus,
  hasVariantPricing,
  resolveAuctionQuality,
}
