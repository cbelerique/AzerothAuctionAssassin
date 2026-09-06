#!/usr/bin/env python3
"""Build compact retail vendor-price formula data from current Wago DB2 CSVs."""

import csv
import io
import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "StaticData" / "vendor_price_formula.json"
BASE_URL = "https://wago.tools/db2/{table}/csv?locale=enUS"


def rows(table):
    request = urllib.request.Request(
        BASE_URL.format(table=table),
        headers={"User-Agent": "AzerothAuctionAssassin/vendor-formula-builder"},
    )
    with urllib.request.urlopen(request, timeout=180) as response:
        text = io.TextIOWrapper(response, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(text)


def number(value, default=0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def main():
    items = {}
    for row in rows("Item"):
        item_id = row.get("ID")
        if item_id:
            items[item_id] = [
                int(number(row.get("ClassID"))),
                int(number(row.get("SubclassID"))),
                int(number(row.get("InventoryType"))),
            ]

    metadata = {}
    for row in rows("ItemSparse"):
        item_id = row.get("ID")
        item = items.get(item_id)
        if not item or item[0] not in (2, 4):
            continue
        metadata[item_id] = item + [
            int(number(row.get("OverallQualityID"))),
            int(number(row.get("VendorStackCount"), 1)) or 1,
            number(row.get("PriceVariance"), 1),
            number(row.get("PriceRandomValue"), 1),
            int(number(row.get("SellPrice"))),
            int(number(row.get("Flags_1"))),
        ]

    def keyed(table, fields):
        return {
            row["ID"]: [number(row.get(field)) for field in fields]
            for row in rows(table)
        }

    payload = {
        "items": metadata,
        "itemPriceBase": keyed("ItemPriceBase", ["Armor", "Weapon"]),
        "quality": keyed("ImportPriceQuality", ["Data"]),
        "weapon": keyed("ImportPriceWeapon", ["Data"]),
        "armor": keyed(
            "ImportPriceArmor",
            ["ClothModifier", "LeatherModifier", "ChainModifier", "PlateModifier"],
        ),
        "shield": keyed("ImportPriceShield", ["Data"]),
        "classModifier": {
            str(int(number(row.get("ClassID")))): number(row.get("PriceModifier"))
            for row in rows("ItemClass")
        },
    }
    OUTPUT.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {len(metadata):,} equippable item records to {OUTPUT}")


if __name__ == "__main__":
    main()
