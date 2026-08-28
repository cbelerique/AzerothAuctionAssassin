import json
import math
import pathlib
import struct
import zlib
import csv


ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789()"


class LuaTable:
    def __init__(self):
        self.array = []
        self.map = []


class Decoder:
    def __init__(self, data):
        self.data = data
        self.pos = 0
        self.strings = []
        self.tables = []

    def read(self, n):
        value = self.data[self.pos:self.pos + n]
        if len(value) != n:
            raise ValueError("Unexpected end of input")
        self.pos += n
        return value

    def integer(self, n):
        return int.from_bytes(self.read(n), "big")

    def string(self, n):
        value = self.read(n).decode("utf-8")
        if n > 2:
            self.strings.append(value)
        return value

    def new_table(self):
        value = LuaTable()
        self.tables.append(value)
        return value

    def table(self, count, value=None):
        value = value or self.new_table()
        for _ in range(count):
            key = self.object()
            item = self.object()
            if item is not None:
                value.map.append((key, item))
        return value

    def array(self, count, value=None):
        value = value or self.new_table()
        for _ in range(count):
            value.array.append(self.object())
        return value

    def mixed(self, array_count, map_count):
        value = self.new_table()
        self.array(array_count, value)
        self.table(map_count, value)
        return value

    def object(self):
        value = self.integer(1)
        if value & 1:
            return (value - 1) // 2
        if value & 3 == 2:
            packed = (value - 2) // 4
            typ, count = packed % 4, packed // 4
            return [self.string, self.table, self.array,
                    lambda c: self.mixed(c % 4 + 1, c // 4 + 1)][typ](count)
        if value & 7 == 4:
            packed = self.integer(1) * 256 + value
            return -((packed - 12) // 16) if value & 15 == 12 else (packed - 4) // 16
        typ = value // 8
        if typ == 0: return None
        if typ in (1, 2): return (-1 if typ == 2 else 1) * self.integer(2)
        if typ in (3, 4): return (-1 if typ == 4 else 1) * self.integer(3)
        if typ in (5, 6): return (-1 if typ == 6 else 1) * self.integer(4)
        if typ in (7, 8): return (-1 if typ == 8 else 1) * self.integer(7)
        if typ == 9: return struct.unpack(">d", self.read(8))[0]
        if typ in (10, 11):
            n = float(self.read(self.integer(1)).decode("ascii"))
            return -n if typ == 11 else n
        if typ in (12, 13): return typ == 12
        if typ in (14, 15, 16): return self.string(self.integer(typ - 13))
        if typ in (17, 18, 19): return self.table(self.integer(typ - 16))
        if typ in (20, 21, 22): return self.array(self.integer(typ - 19))
        if typ in (23, 24, 25):
            n = typ - 22
            return self.mixed(self.integer(n), self.integer(n))
        if typ in (26, 27, 28): return self.strings[self.integer(typ - 25) - 1]
        if typ in (29, 30, 31): return self.tables[self.integer(typ - 28) - 1]
        raise ValueError(f"Unknown LibSerialize type {typ}")

    def all(self):
        version = self.integer(1)
        if version > 2:
            raise ValueError(f"Unsupported LibSerialize version {version}")
        result = []
        while self.pos < len(self.data):
            result.append(self.object())
        return result


def jsonable(value, seen=None):
    seen = seen or set()
    if isinstance(value, list):
        return [jsonable(v, seen) for v in value]
    if not isinstance(value, LuaTable):
        return value
    if id(value) in seen:
        return {"$ref": "recursive/shared table"}
    seen = seen | {id(value)}
    if not value.map:
        return [jsonable(v, seen) for v in value.array]
    result = {}
    for index, item in enumerate(value.array, 1):
        result[str(index)] = jsonable(item, seen)
    for key, item in value.map:
        result[str(key).lower() if isinstance(key, bool) else str(key)] = jsonable(item, seen)
    return result


def main():
    source = pathlib.Path(r"C:\Users\cbele\.codex\attachments\aa20bff0-820b-47ad-b3a8-7a50e8d67c5c\pasted-text.txt")
    encoded = source.read_text(encoding="utf-8").strip()
    packed = bytearray()
    accumulator = bits = 0
    for char in encoded:
        accumulator |= ALPHABET.index(char) << bits
        bits += 6
        while bits >= 8:
            packed.append(accumulator & 255)
            accumulator >>= 8
            bits -= 8
    serialized = zlib.decompress(bytes(packed), -15)
    decoded = Decoder(serialized).all()
    output = pathlib.Path("tsm_export_decoded.json")
    clean = jsonable(decoded)
    output.write_text(json.dumps(clean, indent=2, ensure_ascii=False), encoding="utf-8")
    with pathlib.Path("tsm_items_by_group.csv").open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["item_string", "item_id", "group"])
        for item_string, group in sorted(clean[3].items(), key=lambda row: (row[1], int(row[0].split(":")[1]))):
            writer.writerow([item_string, item_string.split(":", 1)[1], group])

    zero_prices = {
        item_string.split(":", 1)[1]: 0
        for item_string in sorted(clean[3], key=lambda value: int(value.split(":", 1)[1]))
    }
    pathlib.Path("tsm_item_prices_zero.json").write_text(
        json.dumps(zero_prices, indent=2) + "\n",
        encoding="utf-8",
    )

    groups = {}
    for item_string, group in clean[3].items():
        groups.setdefault(group, []).append(item_string)
    operation_data = json.dumps(clean[6], indent=2, ensure_ascii=False)
    report = [
        "# Fully decoded TradeSkillMaster export",
        "",
        f"- Format marker: `{clean[0]}`",
        f"- Export schema version: `{clean[1]}`",
        f"- Root group: `{clean[2]}`",
        f"- Total item assignments: **{len(clean[3]):,}**",
        "- Subgroups: **4**",
        "- Included operations: **1 Auctioning, 1 Sniper**",
        "",
        "## Operation assignments",
        "",
        "Every subgroup is assigned `Sell Material` (Auctioning) and `Main Sniper String` (Sniper).",
        "Crafting, Shopping, Vendoring, and Warehousing contain no operations.",
        "",
        "## Exact operation data",
        "",
        "```json",
        operation_data,
        "```",
        "",
        "## Every item assignment",
    ]
    for group in sorted(groups):
        values = sorted(groups[group], key=lambda value: int(value.split(":")[1]))
        report.extend(["", f"### {group} ({len(values):,} items)", "", ", ".join(values)])
    pathlib.Path("tsm_export_report.md").write_text("\n".join(report) + "\n", encoding="utf-8")
    print(f"Wrote {output.resolve()} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
