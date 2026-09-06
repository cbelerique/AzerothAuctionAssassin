/* eslint-env node */

const VALID_TYPES = new Set(["market", "shopping", "vendor"])

function numberAtLeast(value, minimum = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(minimum, number) : minimum
}

function normalizeOverrides(value) {
  const output = {}
  for (const [rawItemId, rawDiscount] of Object.entries(value || {})) {
    const itemId = Number(rawItemId)
    const discount = numberAtLeast(rawDiscount)
    if (Number.isSafeInteger(itemId) && itemId > 0 && discount <= 100) {
      output[String(itemId)] = discount
    }
  }
  return output
}

function normalizeAlertScenario(raw, index = 0) {
  const type = VALID_TYPES.has(String(raw?.type)) ? String(raw.type) : "market"
  const fallbackName =
    type === "vendor"
      ? "Vendor opportunities"
      : type === "shopping"
      ? "Shopping List deals"
      : "Market deals"
  return {
    id:
      String(raw?.id || "").trim() ||
      `scenario-${Date.now()}-${index}-${Math.random()
        .toString(36)
        .slice(2, 8)}`,
    name: String(raw?.name || fallbackName).trim() || fallbackName,
    type,
    enabled: raw?.enabled !== false,
    minDiscountPercent: Math.min(
      100,
      numberAtLeast(raw?.minDiscountPercent, type === "market" ? 50 : 20)
    ),
    minProfitCopper: Math.trunc(numberAtLeast(raw?.minProfitCopper)),
    minSaleRate: Math.min(1, numberAtLeast(raw?.minSaleRate)),
    maxBuyoutCopper: Math.trunc(numberAtLeast(raw?.maxBuyoutCopper)),
    minVendorUnitProfitCopper: Math.trunc(
      numberAtLeast(raw?.minVendorUnitProfitCopper)
    ),
    minVendorRealmProfitCopper: Math.trunc(
      numberAtLeast(raw?.minVendorRealmProfitCopper)
    ),
    itemDiscountOverrides: normalizeOverrides(raw?.itemDiscountOverrides),
  }
}

function normalizeAlertScenarios(value) {
  return (Array.isArray(value) ? value : []).map(normalizeAlertScenario)
}

function defaultAlertScenarios(config = {}) {
  return [
    normalizeAlertScenario({
      id: "market-default",
      name: "Any item — 50% under market",
      type: "market",
      enabled: Boolean(config.MARKET_SCAN_ALERTS_ENABLED ?? true),
      minDiscountPercent: 50,
      minProfitCopper: Number(config.MARKET_SCAN_MIN_PROFIT_COPPER || 0),
      minSaleRate: Number(config.MARKET_SCAN_MIN_SALE_RATE_PERCENT || 0) / 100,
      maxBuyoutCopper: Number(config.MARKET_SCAN_MAX_BUYOUT_COPPER || 0),
    }),
    normalizeAlertScenario({
      id: "shopping-default",
      name: "Shopping List — 20% under market",
      type: "shopping",
      enabled: false,
      minDiscountPercent: 20,
      minProfitCopper: 0,
      minSaleRate: 0,
      maxBuyoutCopper: 0,
    }),
    normalizeAlertScenario({
      id: "vendor-default",
      name: "Vendor opportunities",
      type: "vendor",
      enabled: Boolean(config.VENDOR_SNIPES_ENABLED),
      minVendorUnitProfitCopper: Number(config.MIN_VENDOR_PROFIT_COPPER || 0),
      minVendorRealmProfitCopper: Number(
        config.MIN_VENDOR_TOTAL_PROFIT_COPPER || 0
      ),
    }),
  ]
}

module.exports = {
  defaultAlertScenarios,
  normalizeAlertScenario,
  normalizeAlertScenarios,
  normalizeOverrides,
}
