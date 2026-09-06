/* eslint-env node */

const { importTsmItems } = require("./tsm-import")

function cleanName(value) {
  let name = String(value || "").trim()
  if (name.includes(";;")) name = name.split(";;", 1)[0].trim()
  if (name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1)
  const bracketed = /^\[([^\]]+)\]$/.exec(name)
  return (bracketed ? bracketed[1] : name).trim()
}

function entryFromText(value) {
  const text = String(value || "").trim()
  if (!text) return null

  const itemLink = /\|Hitem:(\d+)[^|]*\|h\[([^\]]+)\]\|h/i.exec(text)
  if (itemLink) {
    return { kind: "item", itemId: Number(itemLink[1]), name: itemLink[2] }
  }

  const petLink = /\|Hbattlepet:(\d+)[^|]*\|h\[([^\]]+)\]\|h/i.exec(text)
  if (petLink) {
    return {
      kind: "pet",
      petSpeciesId: Number(petLink[1]),
      name: petLink[2],
    }
  }

  const itemKey = /^(?:item:|i:)(\d+)(?::.*)?$/i.exec(text)
  if (itemKey) return { kind: "item", itemId: Number(itemKey[1]), name: "" }

  const petKey = /^(?:battlepet:|pet:|p:)(\d+)(?::.*)?$/i.exec(text)
  if (petKey) {
    return { kind: "pet", petSpeciesId: Number(petKey[1]), name: "" }
  }

  const numericId = /^(\d+)$/.exec(text)
  if (numericId) {
    return { kind: "item", itemId: Number(numericId[1]), name: "" }
  }

  const name = cleanName(text)
  return name ? { kind: "item", itemId: 0, name } : null
}

function parseAuctionatorGroups(raw) {
  const text = String(raw || "")
  if (!/^\s*\*\*\*/m.test(text) && /\\?\^/.test(text)) {
    return text
      .split(/\r?\n/)
      .map((rawLine) => rawLine.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\\?\^/).map((part) => part.trim())
        return {
          name: cleanName(parts.shift()) || "Auctionator Import",
          entries: parts.map(entryFromText).filter(Boolean),
        }
      })
      .filter((group) => group.entries.length)
  }

  const groups = []
  let group = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith("***")) {
      const name = line.replace(/^\*+|\*+$/g, "").trim()
      group = { name: name || "Auctionator Import", entries: [] }
      groups.push(group)
      continue
    }
    if (!group) {
      group = { name: "Auctionator Import", entries: [] }
      groups.push(group)
    }
    const entry = entryFromText(line)
    if (entry) group.entries.push(entry)
  }
  return groups.filter((entry) => entry.entries.length)
}

function parsePlainTsmGroups(raw) {
  const entries = []
  const seen = new Set()
  for (const match of String(raw || "").matchAll(
    /(?:^|[,;\s])([ip]):(\d+)(?=[:;,\s]|$)/gi
  )) {
    const kind = match[1].toLowerCase() === "p" ? "pet" : "item"
    const id = Number(match[2])
    const key = `${kind}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push(
      kind === "pet"
        ? { kind, petSpeciesId: id, name: "" }
        : { kind, itemId: id, name: "" }
    )
  }
  return entries.length ? [{ name: "TSM Import", entries }] : []
}

function parseCompressedTsmGroup(raw) {
  const items = importTsmItems(raw)
  return [
    {
      name: "TSM Import",
      entries: Object.keys(items).map((itemId) => ({
        kind: "item",
        itemId: Number(itemId),
        name: "",
      })),
    },
  ]
}

function parseShoppingListImport(raw, source = "auto") {
  const text = String(raw || "").trim()
  if (!text) throw new Error("Paste a TSM or Auctionator group first.")
  const normalizedSource = ["auto", "tsm", "auctionator"].includes(source)
    ? source
    : "auto"

  if (
    normalizedSource === "auctionator" ||
    /^\s*\*\*\*/m.test(text) ||
    /\\?\^/.test(text)
  ) {
    const groups = parseAuctionatorGroups(text)
    if (!groups.length)
      throw new Error("No Auctionator search terms were found.")
    return { source: "auctionator", groups }
  }

  const plainTsm = parsePlainTsmGroups(text)
  if (plainTsm.length) return { source: "tsm", groups: plainTsm }

  if (normalizedSource === "tsm" || normalizedSource === "auto") {
    return { source: "tsm", groups: parseCompressedTsmGroup(text) }
  }

  throw new Error("The pasted group format was not recognized.")
}

module.exports = {
  cleanName,
  entryFromText,
  parseAuctionatorGroups,
  parsePlainTsmGroups,
  parseShoppingListImport,
}
