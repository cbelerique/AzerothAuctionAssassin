#!/usr/bin/env python3
"""Harvest the SmartSimple Support Hub (Zendesk Guide) into local JSON.

The Help Center content API is public and returns full article bodies, so the
whole knowledge base arrives in a few paginated requests with no scraping and
no LLM involvement.

    python3 harvest_zendesk.py [--locale en-us] [--out DIR]
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ss_common import RAW_DIR, ensure_dir, fetch_json, log  # noqa: E402

BASE = "https://supporthub.smartsimple.com"


def paginate(path: str, key: str, locale: str) -> list[dict]:
    """Walk a Help Center collection endpoint until next_page is exhausted."""
    url = f"{BASE}/api/v2/help_center/{locale}/{path}?per_page=100"
    items: list[dict] = []
    page = 1
    while url:
        log(f"  {key} page {page} ...")
        data = fetch_json(url)
        batch = data.get(key, [])
        items.extend(batch)
        url = data.get("next_page")
        page += 1
        if page > 200:  # runaway guard
            log("  ! stopping: more than 200 pages")
            break
    log(f"  {key}: {len(items)} records")
    return items


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--locale", default="en-us")
    ap.add_argument("--out", default=os.path.join(RAW_DIR, "supporthub"))
    args = ap.parse_args()

    ensure_dir(args.out)
    log(f"Harvesting Support Hub ({BASE}, locale={args.locale})")

    bundle = {}
    for path, key in (
        ("categories.json", "categories"),
        ("sections.json", "sections"),
        ("articles.json", "articles"),
    ):
        try:
            bundle[key] = paginate(path, key, args.locale)
        except Exception as exc:
            log(f"  ! {key} failed: {exc}")
            if key == "articles":
                return 2
            bundle[key] = []

    for key, records in bundle.items():
        target = os.path.join(args.out, f"{key}.json")
        with open(target, "w", encoding="utf-8") as fh:
            json.dump(records, fh, indent=1, sort_keys=True, ensure_ascii=False)
        log(f"  wrote {target}")

    log(f"Done: {len(bundle.get('articles', []))} articles.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
