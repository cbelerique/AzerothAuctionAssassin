/* eslint-env node, es6 */

// Runtime port of the MIT-licensed TradeSkillMaster LibBonusId algorithm.
// Source: https://github.com/TradeSkillMaster/LibBonusId

const OP_GROUP = { scale: "level", set: "level", add: "add" }
const DEFAULT_DROP_LEVEL = 80
const TREE_BONUS_ID = 3524

function interpolate(curve, value) {
  if (!curve || !Number.isFinite(Number(value))) return null
  const points = Object.entries(curve)
    .map(([x, y]) => [Number(x), Number(y)])
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    .sort(([left], [right]) => left - right)
  if (!points.length) return null
  const target = Number(value)
  if (target <= points[0][0]) return Math.floor(points[0][1] + 0.5)
  if (target >= points.at(-1)[0]) return Math.floor(points.at(-1)[1] + 0.5)
  for (let index = 1; index < points.length; index += 1) {
    const [upperX, upperY] = points[index]
    if (target > upperX) continue
    const [lowerX, lowerY] = points[index - 1]
    const result =
      lowerY + ((target - lowerX) / (upperX - lowerX)) * (upperY - lowerY)
    return Math.floor(result + 0.5)
  }
  return null
}

function getItemLevel(data, itemID) {
  const starts = data?.itemRangeStarts || []
  const levels = data?.itemRangeLevels || []
  let low = 0
  let high = starts.length - 1
  let found = -1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (Number(starts[middle]) <= itemID) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found >= 0 ? Number(levels[found]) || 0 : 0
}

function resolveBonusIDs(data, itemID, rawBonusIDs) {
  const ids = []
  for (const rawID of rawBonusIDs || []) {
    const id = Number(rawID)
    if (!Number.isFinite(id)) continue
    if (id === TREE_BONUS_ID) {
      const listIndex = data?.itemTreeBonuses?.[itemID]
      if (listIndex != null) {
        ids.push(...(data?.treeBonusLists?.[listIndex - 1] || []))
      }
      continue
    }
    const redirect = data?.bonuses?.[id]?.redirect
    ids.push(redirect == null ? id : Number(redirect))
  }
  return ids.sort((left, right) => {
    const leftPriority = Number(data?.bonuses?.[left]?.sortPriority) || 0
    const rightPriority = Number(data?.bonuses?.[right]?.sortPriority) || 0
    return leftPriority === rightPriority
      ? left - right
      : leftPriority - rightPriority
  })
}

function hasItemLevelOperation(data, auction) {
  const itemID = Number(auction?.item?.id)
  return resolveBonusIDs(data, itemID, auction?.item?.bonus_lists).some(
    (id) => data?.bonuses?.[id] && !data.bonuses[id].redirect
  )
}

function collectBonus(collected, groups, bonus) {
  const group = OP_GROUP[bonus.op]
  if (!group) {
    collected.push(bonus)
    return
  }
  const previousIndex = groups[group]
  if (previousIndex == null) {
    groups[group] = collected.length
    collected.push(bonus)
    return
  }
  const previousPriority = collected[previousIndex].priority
  const newPriority = bonus.priority
  if (
    previousPriority == null ||
    newPriority == null ||
    Number(newPriority) <= Number(previousPriority)
  ) {
    collected[previousIndex] = bonus
  }
}

function applyContentTuning(data, dropLevel, contentTuningID, key) {
  const tuning = data?.contentTuning?.[contentTuningID]
  const operation = tuning?.[key] || tuning?.op
  if (!Array.isArray(operation)) return dropLevel
  const [name, first, second, third] = operation
  if (name === "cap") return Math.min(dropLevel, first)
  if (name === "clamp") return Math.min(Math.max(dropLevel, first), second)
  if (name === "const") return first
  if (name === "capAdd") return Math.min(dropLevel, first) + second
  if (name === "capAddFloor") {
    return Math.max(Math.min(dropLevel, first) + second, third)
  }
  return dropLevel
}

function calculateItemLevel(data, auction) {
  const itemID = Number(auction?.item?.id)
  if (!Number.isSafeInteger(itemID) || itemID <= 0 || !data) return null
  const modifiers = Array.isArray(auction?.item?.modifiers)
    ? auction.item.modifiers
    : []
  const modifierValue = (type) => {
    const value = modifiers.find((entry) => Number(entry?.type) === type)?.value
    return Number.isFinite(Number(value)) && Number(value) !== 0
      ? Number(value)
      : null
  }
  const modifierDropLevel = modifierValue(9)
  const modifierContentTuningID = modifierValue(28)
  const bonusIDs = resolveBonusIDs(data, itemID, auction?.item?.bonus_lists)
  let itemLevel = getItemLevel(data, itemID)
  let hasMidnightScaling = Boolean(data?.midnightItems?.[itemID])
  const collected = []
  const groups = {}

  for (const indirect of [true, false]) {
    for (const id of bonusIDs) {
      const bonus = data?.bonuses?.[id]
      if (!bonus || bonus.redirect || Boolean(bonus.indirect) !== indirect) {
        continue
      }
      collectBonus(collected, groups, bonus)
      if (bonus.midnight === "set") hasMidnightScaling = true
    }
  }

  const squish = (value) =>
    value > Number(data.squishMax) ? 1 : interpolate(data.squishCurve, value)
  if (!collected.length) {
    return hasMidnightScaling ? itemLevel : squish(itemLevel)
  }

  for (const bonus of collected) {
    if (bonus.op === "legacyAdd") {
      itemLevel += Number(bonus.amount)
    } else if (bonus.op === "add") {
      if (bonus.midnight === "force" && !hasMidnightScaling) {
        hasMidnightScaling = true
        itemLevel = squish(itemLevel)
      }
      itemLevel += Number(bonus.amount)
    } else if (bonus.op === "set") {
      itemLevel = Number(bonus.itemLevel)
    } else if (bonus.op === "scale") {
      let dropLevel =
        Number(bonus.defaultLevel) || modifierDropLevel || DEFAULT_DROP_LEVEL
      if (
        !bonus.defaultLevel &&
        bonus.contentTuningKey &&
        (!bonus.contentTuningDefaultOnly || !modifierDropLevel)
      ) {
        const tuningID = modifierContentTuningID || bonus.contentTuningId
        if (tuningID) {
          dropLevel = applyContentTuning(
            data,
            dropLevel,
            tuningID,
            bonus.contentTuningKey
          )
        }
      }
      const curve = data?.curves?.[Number(bonus.curveId)]
      const scaled = interpolate(curve, dropLevel)
      if (scaled == null) return null
      itemLevel = scaled + Number(bonus.offset || 0)
    } else {
      return null
    }
    if (bonus.extraAmount != null) itemLevel += Number(bonus.extraAmount)
    if (bonus.midnight === "set") hasMidnightScaling = true
    else if (bonus.midnight === "squish" && hasMidnightScaling) {
      itemLevel = squish(itemLevel)
    }
  }

  itemLevel = Math.max(itemLevel, 1)
  if (!hasMidnightScaling) itemLevel = squish(itemLevel)
  return Number.isSafeInteger(itemLevel) ? itemLevel : null
}

// Curve-scaled legacy items use the curve output for their displayed stats,
// but their NPC sell value remains anchored to the curve's base output.
function calculateVendorPriceItemLevel(data, auction, displayItemLevel) {
  const itemID = Number(auction?.item?.id)
  const bonusIDs = resolveBonusIDs(data, itemID, auction?.item?.bonus_lists)
  for (const id of bonusIDs) {
    const bonus = data?.bonuses?.[id]
    if (bonus?.op !== "scale" || bonus.midnight !== "set") continue
    const curve = data?.curves?.[Number(bonus.curveId)]
    const firstPoint = Object.entries(curve || {})
      .map(([x, y]) => [Number(x), Number(y)])
      .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
      .sort(([left], [right]) => left - right)[0]
    if (firstPoint) return firstPoint[1] + Number(bonus.offset || 0)
  }
  return displayItemLevel
}

module.exports = {
  calculateItemLevel,
  calculateVendorPriceItemLevel,
  hasItemLevelOperation,
  interpolate,
}
