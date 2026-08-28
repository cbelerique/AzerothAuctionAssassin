const zlib = require("zlib")

const PRINT_ALPHABET =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789()"

class LuaTable {
  constructor() {
    this.array = []
    this.map = new Map()
  }
}

class LibSerializeDecoder {
  constructor(data) {
    this.data = data
    this.position = 0
    this.stringRefs = []
    this.tableRefs = []
  }

  read(length) {
    const end = this.position + length
    if (end > this.data.length) throw new Error("Unexpected end of TSM data")
    const value = this.data.subarray(this.position, end)
    this.position = end
    return value
  }

  readInt(length) {
    let value = 0
    for (const byte of this.read(length)) value = value * 256 + byte
    return value
  }

  readString(length) {
    const value = this.read(length).toString("utf8")
    if (length > 2) this.stringRefs.push(value)
    return value
  }

  newTable() {
    const value = new LuaTable()
    this.tableRefs.push(value)
    return value
  }

  readTable(count, value = this.newTable()) {
    for (let index = 0; index < count; index += 1) {
      const key = this.readObject()
      const entry = this.readObject()
      if (entry !== null) value.map.set(key, entry)
    }
    return value
  }

  readArray(count, value = this.newTable()) {
    for (let index = 0; index < count; index += 1) {
      value.array.push(this.readObject())
    }
    return value
  }

  readMixed(arrayCount, mapCount) {
    const value = this.newTable()
    this.readArray(arrayCount, value)
    this.readTable(mapCount, value)
    return value
  }

  readObject() {
    const value = this.readInt(1)

    if (value % 2 === 1) return (value - 1) / 2

    if (value % 4 === 2) {
      const packed = (value - 2) / 4
      const type = packed % 4
      const count = Math.floor(packed / 4)
      if (type === 0) return this.readString(count)
      if (type === 1) return this.readTable(count)
      if (type === 2) return this.readArray(count)
      return this.readMixed((count % 4) + 1, Math.floor(count / 4) + 1)
    }

    if (value % 8 === 4) {
      const packed = this.readInt(1) * 256 + value
      return value % 16 === 12 ? -(packed - 12) / 16 : (packed - 4) / 16
    }

    const type = value / 8
    if (type === 0) return null
    if (type >= 1 && type <= 8) {
      const lengths = [2, 2, 3, 3, 4, 4, 7, 7]
      const result = this.readInt(lengths[type - 1])
      return type % 2 === 0 ? -result : result
    }
    if (type === 9) return this.read(8).readDoubleBE(0)
    if (type === 10 || type === 11) {
      const result = Number(this.read(this.readInt(1)).toString("ascii"))
      return type === 11 ? -result : result
    }
    if (type === 12 || type === 13) return type === 12
    if (type >= 14 && type <= 16)
      return this.readString(this.readInt(type - 13))
    if (type >= 17 && type <= 19)
      return this.readTable(this.readInt(type - 16))
    if (type >= 20 && type <= 22)
      return this.readArray(this.readInt(type - 19))
    if (type >= 23 && type <= 25) {
      const length = type - 22
      return this.readMixed(this.readInt(length), this.readInt(length))
    }
    if (type >= 26 && type <= 28) {
      const reference = this.readInt(type - 25)
      if (!this.stringRefs[reference - 1])
        throw new Error("Invalid TSM string reference")
      return this.stringRefs[reference - 1]
    }
    if (type >= 29 && type <= 31) {
      const reference = this.readInt(type - 28)
      if (!this.tableRefs[reference - 1])
        throw new Error("Invalid TSM table reference")
      return this.tableRefs[reference - 1]
    }
    throw new Error(`Unsupported TSM serialized type: ${type}`)
  }

  decodeAll() {
    const version = this.readInt(1)
    if (version > 2)
      throw new Error(`Unsupported LibSerialize version: ${version}`)
    const values = []
    while (this.position < this.data.length) values.push(this.readObject())
    return values
  }
}

function decodeForPrint(encoded) {
  const input = String(encoded || "").replace(/\s/g, "")
  if (!input) throw new Error("Paste a TSM group export string")

  const output = []
  let accumulator = 0
  let bits = 0
  for (const character of input) {
    const value = PRINT_ALPHABET.indexOf(character)
    if (value < 0) throw new Error(`Invalid TSM character: ${character}`)
    accumulator += value * 2 ** bits
    bits += 6
    while (bits >= 8) {
      output.push(accumulator % 256)
      accumulator = Math.floor(accumulator / 256)
      bits -= 8
    }
  }
  return Buffer.from(output)
}

function importTsmItems(encoded) {
  let serialized
  try {
    serialized = zlib.inflateRawSync(decodeForPrint(encoded))
  } catch (error) {
    throw new Error(`Invalid or damaged TSM export: ${error.message}`)
  }

  const values = new LibSerializeDecoder(serialized).decodeAll()
  if (values[0] !== "TSM_EXPORT")
    throw new Error("This is not a TSM group export string")

  const itemAssignments = values[3]
  if (!(itemAssignments instanceof LuaTable))
    throw new Error("The TSM export does not contain an item table")

  const items = {}
  for (const itemString of itemAssignments.map.keys()) {
    const match = /^i:(\d+)$/.exec(String(itemString))
    if (match) items[match[1]] = 0
  }
  if (Object.keys(items).length === 0)
    throw new Error("No standard item IDs were found in the TSM export")
  return items
}

module.exports = { importTsmItems }
