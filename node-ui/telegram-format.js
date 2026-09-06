function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function formatTelegramMarkup(text) {
  return escapeHtml(text)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
}

function parseCodeFields(value) {
  const fields = {}
  for (const line of String(value || "").split("\n")) {
    const match = line.trim().match(/^`([^`]+):?`\s*:?[ \t]*(.*)$/)
    if (!match) continue
    fields[match[1].replace(/:\s*$/, "")] = match[2].trim()
  }
  return fields
}

function descriptionValue(description, key) {
  const match = String(description || "").match(
    new RegExp(`^${key}:\\s*(.+)$`, "im")
  )
  return match ? match[1].trim() : ""
}

function compactVendorEmbed(embed) {
  if (!/VENDOR PROFIT FOUND/i.test(String(embed?.title || ""))) return embed
  const fields = (embed.fields || []).map((field) => {
    const original = String(field.value || "")
    if (/^Vendor Buy:/im.test(original)) return field
    const values = parseCodeFields(original)
    const itemId = Number(values.itemID)
    const links =
      Number.isInteger(itemId) && itemId > 0
        ? `[Wowhead](https://www.wowhead.com/item=${itemId}) · [Market data](https://saddlebagexchange.com/wow/item-data/${itemId})`
        : ""
    return {
      ...field,
      value: [
        `Realm: ${
          values.realmNames ||
          descriptionValue(embed.description, "realmNames") ||
          "Unknown realm"
        }`,
        `Buy: ${values.unit_buy_price || "—"}`,
        `Vendor Buy: ${values.vendor_unit_price || "—"}`,
        `Count at this price: ${values.quantity || "1"}`,
        links,
      ]
        .filter(Boolean)
        .join("\n"),
    }
  })
  return {
    ...embed,
    description: `${fields.length} vendoring finding${
      fields.length === 1 ? "" : "s"
    }.`,
    fields,
  }
}

function formatEmbedForTelegram(sourceEmbed) {
  const embed = compactVendorEmbed(sourceEmbed)
  const lines = [`<b>${escapeHtml(embed.title)}</b>`]
  if (embed.description) lines.push(formatTelegramMarkup(embed.description))
  for (const field of embed.fields || []) {
    lines.push(`\n<b>${escapeHtml(field.name)}</b>`)
    lines.push(formatTelegramMarkup(field.value))
  }
  return lines.join("\n")
}

module.exports = {
  escapeHtml,
  formatEmbedForTelegram,
}
