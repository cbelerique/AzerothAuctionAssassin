#!/usr/bin/python3
"""Bulk-edit per-item/pet price thresholds (AzerothAuctionAssassinData/desired_items.json
and desired_pets.json) from the command line instead of hand-editing JSON.

Examples:
    python manage_desired_items.py add 194641:500000 159840:40000
    python manage_desired_items.py add --file new_snipes.txt
    python manage_desired_items.py --kind pets add 2851:50
    python manage_desired_items.py list
    python manage_desired_items.py remove 194641 159840
"""
import argparse
import json
import os

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "AzerothAuctionAssassinData")


def _file_for(kind):
    name = "desired_pets.json" if kind == "pets" else "desired_items.json"
    return os.path.join(DATA_DIR, name)


def _load(path):
    if os.path.exists(path):
        with open(path) as f:
            content = f.read().strip()
            return json.loads(content) if content else {}
    return {}


def _save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write("\n")


def _normalize_pair(raw):
    """Accept 'id:price', 'id,price', or 'id price' and return (id, price)."""
    raw = raw.strip()
    for sep in (":", ","):
        if sep in raw:
            item_id, price = raw.split(sep, 1)
            return item_id.strip(), price.strip()
    parts = raw.split()
    if len(parts) == 2:
        return parts[0].strip(), parts[1].strip()
    raise ValueError(f"'{raw}' is not in id:price format, e.g. 194641:500000")


def _parse_pairs(raw_pairs):
    parsed = {}
    for raw in raw_pairs:
        item_id, price = _normalize_pair(raw)
        parsed[item_id] = float(price)
    return parsed


def cmd_add(args):
    path = _file_for(args.kind)
    data = _load(path)

    raw_pairs = list(args.pairs)
    if args.file:
        with open(args.file) as f:
            raw_pairs += [
                line.strip()
                for line in f
                if line.strip() and not line.strip().startswith("#")
            ]

    if not raw_pairs:
        print("No id:price pairs given (use positional args or --file).")
        return

    new_entries = _parse_pairs(raw_pairs)
    data.update(new_entries)
    _save(path, data)

    print(f"Set {len(new_entries)} {args.kind} threshold(s) in {path}:")
    for item_id, price in sorted(new_entries.items(), key=lambda kv: int(kv[0])):
        print(f"  {item_id}: {price}")
    print(f"Total {args.kind} tracked: {len(data)}")


def cmd_remove(args):
    path = _file_for(args.kind)
    data = _load(path)

    removed = []
    for item_id in args.ids:
        item_id = str(item_id)
        if item_id in data:
            del data[item_id]
            removed.append(item_id)

    _save(path, data)
    print(f"Removed {len(removed)} {args.kind}: {removed}")
    print(f"Total {args.kind} tracked: {len(data)}")


def cmd_list(args):
    path = _file_for(args.kind)
    data = _load(path)

    if not data:
        print(f"No {args.kind} thresholds set in {path}")
        return

    for item_id, price in sorted(data.items(), key=lambda kv: int(kv[0])):
        print(f"  {item_id}: {price}")
    print(f"Total {args.kind} tracked: {len(data)}")


def main():
    parser = argparse.ArgumentParser(
        description="Bulk manage per-item/pet price thresholds for AzerothAuctionAssassin."
    )
    parser.add_argument(
        "--kind",
        choices=["items", "pets"],
        default="items",
        help="edit desired_items.json (default) or desired_pets.json",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    add_p = sub.add_parser("add", help="add or update one or more id:price thresholds")
    add_p.add_argument(
        "pairs", nargs="*", help="id:price pairs, e.g. 194641:500000 159840:40000"
    )
    add_p.add_argument("--file", help="path to a text file with one id:price pair per line")
    add_p.set_defaults(func=cmd_add)

    remove_p = sub.add_parser("remove", help="remove one or more item/pet ids")
    remove_p.add_argument("ids", nargs="+", help="item/pet ids to remove")
    remove_p.set_defaults(func=cmd_remove)

    list_p = sub.add_parser("list", help="list all current thresholds")
    list_p.set_defaults(func=cmd_list)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
