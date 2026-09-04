const HOUR_MS = 60 * 60 * 1000
const WINDOW_EDGE_MS = 60 * 1000

function timestamp(value) {
  const parsed = new Date(value || "").getTime()
  return Number.isFinite(parsed) ? parsed : 0
}

function latestBlizzardUpdateTime(updates, region) {
  const wantedRegion = String(region || "").toUpperCase()
  let latest = 0
  for (const update of Object.values(updates || {})) {
    if (!/blizzard/i.test(String(update?.source || ""))) continue
    if (
      wantedRegion &&
      String(update?.region || "").toUpperCase() !== wantedRegion
    ) {
      continue
    }
    latest = Math.max(
      latest,
      timestamp(update?.lastUploadTimeRaw) || timestamp(update?.retrievedAt)
    )
  }
  return latest
}

function isFeedPollingWindow(now, lastUpdate) {
  const current = Number(now)
  const previous = Number(lastUpdate)
  if (
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous <= 0
  ) {
    return true
  }
  const elapsed = current - previous
  if (elapsed < 59 * 60 * 1000) return false
  const hourlyPhase = elapsed % HOUR_MS
  return (
    hourlyPhase >= HOUR_MS - WINDOW_EDGE_MS || hourlyPhase <= WINDOW_EDGE_MS
  )
}

module.exports = {
  isFeedPollingWindow,
  latestBlizzardUpdateTime,
}
