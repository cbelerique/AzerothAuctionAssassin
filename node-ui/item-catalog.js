/* eslint-env node */

const fs = require("fs")
const path = require("path")

const ITEM_CLASSES = {
  0: "Consumable",
  1: "Container",
  2: "Weapon",
  3: "Gem",
  4: "Armor",
  5: "Reagent",
  6: "Projectile",
  7: "Trade Goods",
  8: "Item Enhancement",
  9: "Recipe",
  10: "Money",
  11: "Quiver",
  12: "Quest",
  13: "Key",
  14: "Permanent",
  15: "Miscellaneous",
  16: "Glyph",
  17: "Battle Pet",
  18: "WoW Token",
  19: "Profession",
}

const ITEM_SUBCLASSES = {
  2: {
    0: "One-Handed Axe",
    1: "Two-Handed Axe",
    2: "Bow",
    3: "Gun",
    4: "One-Handed Mace",
    5: "Two-Handed Mace",
    6: "Polearm",
    7: "One-Handed Sword",
    8: "Two-Handed Sword",
    10: "Staff",
    13: "Fist Weapon",
    14: "Miscellaneous",
    15: "Dagger",
    16: "Thrown",
    18: "Crossbow",
    19: "Wand",
    20: "Fishing Pole",
  },
  4: {
    0: "Miscellaneous",
    1: "Cloth",
    2: "Leather",
    3: "Mail",
    4: "Plate",
    5: "Cosmetic",
    6: "Shield",
    7: "Libram",
    8: "Idol",
    9: "Totem",
    10: "Sigil",
    11: "Relic",
  },
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function localizedName(value) {
  if (typeof value === "string") return value
  return String(value?.en_US || value?.en_GB || "")
}

function normalizeCatalogItem(item) {
  const itemId = Number(item?.id ?? item?.itemID)
  if (!Number.isSafeInteger(itemId) || itemId <= 0) return null
  const classId = Number(
    item?.item_class?.id ?? item?.item_class ?? item?.classId
  )
  const subclassId = Number(
    item?.item_subclass?.id ?? item?.item_subclass ?? item?.subclassId
  )
  return {
    itemId,
    name: localizedName(item?.name ?? item?.itemName),
    classId: Number.isSafeInteger(classId) ? classId : null,
    className:
      localizedName(item?.item_class?.name) ||
      ITEM_CLASSES[classId] ||
      "Unknown",
    subclassId: Number.isSafeInteger(subclassId) ? subclassId : null,
    subclassName:
      localizedName(item?.item_subclass?.name) ||
      ITEM_SUBCLASSES[classId]?.[subclassId] ||
      "Unknown",
    quality:
      Number(item?.quality?.type ?? item?.itemQuality ?? item?.quality) || null,
    updatedAt: new Date().toISOString(),
  }
}

function loadItemCatalog(dataDir, staticDir) {
  const saved = readJson(path.join(dataDir, "item-catalog.json"), {
    schema: 1,
    items: {},
  })
  saved.schema = 1
  saved.items ||= {}
  const seed = readJson(path.join(staticDir, "ilvl_items.json"), {})
  for (const raw of Object.values(seed)) {
    const normalized = normalizeCatalogItem(raw)
    if (normalized && !saved.items[String(normalized.itemId)]) {
      saved.items[String(normalized.itemId)] = normalized
    }
  }
  return saved
}

function saveItemCatalog(dataDir, catalog) {
  const filePath = path.join(dataDir, "item-catalog.json")
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(catalog, null, 2))
  return filePath
}

function catalogItem(catalog, itemId, fallbackName = "") {
  const saved = catalog?.items?.[String(itemId)]
  if (saved) return saved
  if (Number(itemId) === 82800) {
    return {
      itemId: 82800,
      name: fallbackName || "Caged Battle Pet",
      classId: 17,
      className: "Battle Pet",
      subclassId: 0,
      subclassName: "Battle Pet",
    }
  }
  return {
    itemId: Number(itemId),
    name: fallbackName,
    classId: null,
    className: "Unknown",
    subclassId: null,
    subclassName: "Unknown",
  }
}

function catalogFilters(catalog) {
  const classes = Object.entries(ITEM_CLASSES).map(([id, name]) => ({
    id: Number(id),
    name,
    subtypes: Object.entries(ITEM_SUBCLASSES[id] || {}).map(
      ([subclassId, subclassName]) => ({
        id: Number(subclassId),
        name: subclassName,
      })
    ),
  }))
  for (const item of Object.values(catalog?.items || {})) {
    if (item.classId == null || item.subclassId == null) continue
    const entry = classes.find((value) => value.id === Number(item.classId))
    if (!entry) continue
    if (!entry.subtypes.some((value) => value.id === Number(item.subclassId))) {
      entry.subtypes.push({
        id: Number(item.subclassId),
        name: item.subclassName,
      })
    }
  }
  for (const entry of classes) {
    entry.subtypes.sort((left, right) => left.name.localeCompare(right.name))
  }
  return classes
}

module.exports = {
  ITEM_CLASSES,
  ITEM_SUBCLASSES,
  catalogFilters,
  catalogItem,
  loadItemCatalog,
  normalizeCatalogItem,
  saveItemCatalog,
}
