/* eslint-env node */

function positiveInteger(value) {
  const number = Math.trunc(Number(value))
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

function safeId(value, prefix = "list") {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return normalized || `${prefix}-${Date.now().toString(36)}`
}

function normalizeRule(raw, index = 0) {
  const kind = raw?.kind === "pet" ? "pet" : "item"
  const itemId = positiveInteger(raw?.itemId)
  const petSpeciesId = positiveInteger(raw?.petSpeciesId ?? raw?.petID)
  if ((kind === "item" && !itemId) || (kind === "pet" && !petSpeciesId)) {
    return null
  }
  return {
    id: safeId(raw?.id, `rule-${index + 1}`),
    kind,
    itemId: kind === "item" ? itemId : 0,
    petSpeciesId: kind === "pet" ? petSpeciesId : 0,
    name: String(raw?.name || "").trim(),
    maxBuyoutCopper: positiveInteger(
      raw?.maxBuyoutCopper ?? raw?.price ?? raw?.buyout
    ),
    minItemLevel: positiveInteger(raw?.minItemLevel ?? raw?.minLevel),
    maxItemLevel: positiveInteger(raw?.maxItemLevel ?? raw?.maxLevel),
    minQuality: Number.isFinite(Number(raw?.minQuality))
      ? Number(raw.minQuality)
      : -1,
  }
}

function normalizeShoppingLists(raw) {
  const source = Array.isArray(raw) ? { lists: raw } : raw || {}
  const seen = new Set()
  const lists = []
  for (const [index, list] of (source.lists || []).entries()) {
    let id = safeId(list?.id || list?.name, `list-${index + 1}`)
    while (seen.has(id)) id = `${id}-${index + 1}`
    seen.add(id)
    const rules = (Array.isArray(list?.rules) ? list.rules : [])
      .map(normalizeRule)
      .filter(Boolean)
    lists.push({
      id,
      name: String(list?.name || `Shopping List ${index + 1}`).trim(),
      rules,
      createdAt: String(list?.createdAt || new Date().toISOString()),
      updatedAt: String(list?.updatedAt || new Date().toISOString()),
    })
  }
  return { schema: 1, lists }
}

function migrateLegacyShoppingLists(desiredItems = {}, petRules = []) {
  const now = new Date().toISOString()
  const lists = []
  const itemRules = Object.entries(desiredItems || {})
    .map(([itemId, price], index) =>
      normalizeRule(
        {
          id: `legacy-item-${itemId}`,
          kind: "item",
          itemId,
          maxBuyoutCopper: Math.round(Number(price) || 0),
        },
        index
      )
    )
    .filter(Boolean)
  if (itemRules.length) {
    lists.push({
      id: "legacy-items",
      name: "Imported Shopping List",
      rules: itemRules,
      createdAt: now,
      updatedAt: now,
    })
  }
  const normalizedPets = (petRules || [])
    .map((rule, index) =>
      normalizeRule(
        {
          ...rule,
          id: `legacy-pet-${rule.petID || index + 1}`,
          kind: "pet",
          petSpeciesId: rule.petID,
          maxBuyoutCopper: rule.price,
        },
        index
      )
    )
    .filter(Boolean)
  if (normalizedPets.length) {
    lists.push({
      id: "legacy-pets",
      name: "Imported Pet List",
      rules: normalizedPets,
      createdAt: now,
      updatedAt: now,
    })
  }
  if (!lists.length) {
    lists.push({
      id: "my-shopping-list",
      name: "My Shopping List",
      rules: [],
      createdAt: now,
      updatedAt: now,
    })
  }
  return normalizeShoppingLists({ schema: 1, lists })
}

function selectedRuleMatcher(shoppingLists, selectedListIds) {
  const selected = new Set((selectedListIds || []).map(String))
  if (!selected.size) return null
  const itemRules = new Map()
  const petRules = new Map()
  for (const list of normalizeShoppingLists(shoppingLists).lists) {
    if (!selected.has(list.id)) continue
    for (const rule of list.rules) {
      const target = rule.kind === "pet" ? petRules : itemRules
      const key = rule.kind === "pet" ? rule.petSpeciesId : rule.itemId
      if (!target.has(key)) target.set(key, [])
      target.get(key).push(rule)
    }
  }
  return (auction, unitPrice, itemLevel = 0, quality = -1) => {
    const petId = positiveInteger(auction?.item?.pet_species_id)
    const itemId = positiveInteger(auction?.item?.id)
    const rules = petId
      ? petRules.get(petId) || []
      : itemRules.get(itemId) || []
    return rules.some((rule) => {
      if (rule.maxBuyoutCopper > 0 && unitPrice > rule.maxBuyoutCopper) {
        return false
      }
      if (rule.minItemLevel > 0 && itemLevel < rule.minItemLevel) return false
      if (rule.maxItemLevel > 0 && itemLevel > rule.maxItemLevel) return false
      if (rule.minQuality >= 0 && quality >= 0 && quality < rule.minQuality) {
        return false
      }
      return true
    })
  }
}

module.exports = {
  migrateLegacyShoppingLists,
  normalizeRule,
  normalizeShoppingLists,
  selectedRuleMatcher,
}
