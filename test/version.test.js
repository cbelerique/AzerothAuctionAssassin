const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.resolve(__dirname, "..")
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
const lock = JSON.parse(
  fs.readFileSync(path.join(root, "package-lock.json"), "utf8")
)

assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
assert.equal(lock.version, pkg.version)
assert.equal(lock.packages[""].version, pkg.version)

console.log(`version tests passed (${pkg.version})`)
