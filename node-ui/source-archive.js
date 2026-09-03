/* eslint-env node */

const fs = require("fs")
const path = require("path")

function safeSegment(value, fallback = "source") {
  const safe = String(value || "")
    .trim()
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
  return safe || fallback
}

function archiveTimestamp(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date
  return safeDate.toISOString().replace(/[:.]/g, "-")
}

function uniqueArchivePath(directory, basename, extension) {
  let counter = 1
  let candidate = path.join(directory, `${basename}${extension}`)
  while (fs.existsSync(candidate)) {
    counter += 1
    candidate = path.join(directory, `${basename}-${counter}${extension}`)
  }
  return candidate
}

function archiveSource({
  dataDir,
  category,
  sourceName,
  extension,
  content,
  retrievedAt = new Date().toISOString(),
  metadata = {},
}) {
  const categoryParts = (Array.isArray(category) ? category : [category]).map(
    (part) => safeSegment(part, "other")
  )
  const directory = path.join(dataDir, "source-archive", ...categoryParts)
  fs.mkdirSync(directory, { recursive: true })
  const safeExtension = String(extension || ".dat").startsWith(".")
    ? String(extension || ".dat")
    : `.${extension}`
  const basename = `${archiveTimestamp(retrievedAt)}-${safeSegment(sourceName)}`
  const filePath = uniqueArchivePath(directory, basename, safeExtension)
  fs.writeFileSync(filePath, content, { encoding: "utf8", flag: "wx" })
  fs.writeFileSync(
    `${filePath}.meta.json`,
    JSON.stringify(
      {
        sourceFile: path.basename(filePath),
        retrievedAt,
        ...metadata,
      },
      null,
      2
    ),
    { encoding: "utf8", flag: "wx" }
  )
  return filePath
}

async function archiveSourceAsync({
  dataDir,
  category,
  sourceName,
  extension,
  content,
  retrievedAt = new Date().toISOString(),
  metadata = {},
}) {
  const categoryParts = (Array.isArray(category) ? category : [category]).map(
    (part) => safeSegment(part, "other")
  )
  const directory = path.join(dataDir, "source-archive", ...categoryParts)
  await fs.promises.mkdir(directory, { recursive: true })
  const safeExtension = String(extension || ".dat").startsWith(".")
    ? String(extension || ".dat")
    : `.${extension}`
  const basename = `${archiveTimestamp(retrievedAt)}-${safeSegment(sourceName)}`
  const filePath = uniqueArchivePath(directory, basename, safeExtension)
  await fs.promises.writeFile(filePath, content, {
    encoding: "utf8",
    flag: "wx",
  })
  await fs.promises.writeFile(
    `${filePath}.meta.json`,
    JSON.stringify(
      {
        sourceFile: path.basename(filePath),
        retrievedAt,
        ...metadata,
      },
      null,
      2
    ),
    { encoding: "utf8", flag: "wx" }
  )
  return filePath
}

module.exports = {
  archiveSource,
  archiveSourceAsync,
  archiveTimestamp,
  safeSegment,
}
