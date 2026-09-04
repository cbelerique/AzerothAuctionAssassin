#!/usr/bin/env python3
"""Harvest SmartWiki (wiki.smartsimple.com, MediaWiki) into local JSON.

Defaults to the categories an implementation consultant actually lives in.
Pass --all to mirror every content page instead.

    python3 harvest_wiki.py
    python3 harvest_wiki.py --category "Custom Field Types"
    python3 harvest_wiki.py --all --limit 4000
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ss_common import RAW_DIR, ensure_dir, fetch_json, log  # noqa: E402

API = "https://wiki.smartsimple.com/api.php"

# The configuration surface a field/layout consultant touches most.
DEFAULT_CATEGORIES = [
    "Custom Fields",
    "Custom Field Types",
    "Universal Tracking Application",
    "Variables",
    "Roles and Security",
    "System Configuration",
    "Workflows",
    "Reports",
]


def api(params: dict) -> dict:
    params = dict(params, format="json", formatversion="2")
    return fetch_json(API + "?" + urllib.parse.urlencode(params))


def category_members(name: str, limit: int) -> list[str]:
    titles: list[str] = []
    cont = None
    while len(titles) < limit:
        params = {
            "action": "query",
            "list": "categorymembers",
            "cmtitle": f"Category:{name}",
            "cmlimit": "500",
            "cmtype": "page|subcat",
        }
        if cont:
            params["cmcontinue"] = cont
        data = api(params)
        for member in data.get("query", {}).get("categorymembers", []):
            title = member.get("title", "")
            if title.startswith("Category:"):
                # Recurse one level into subcategories.
                titles.extend(category_members(title.split(":", 1)[1], limit))
            else:
                titles.append(title)
        cont = data.get("continue", {}).get("cmcontinue")
        if not cont:
            break
    return titles


def all_pages(limit: int) -> list[str]:
    titles: list[str] = []
    cont = None
    while len(titles) < limit:
        params = {
            "action": "query",
            "list": "allpages",
            "aplimit": "500",
            "apnamespace": "0",
            "apfilterredir": "nonredirects",
        }
        if cont:
            params["apcontinue"] = cont
        data = api(params)
        titles.extend(p["title"] for p in data.get("query", {}).get("allpages", []))
        cont = data.get("continue", {}).get("apcontinue")
        if not cont:
            break
    return titles[:limit]


def fetch_page(title: str) -> dict | None:
    """Render one page to HTML so the shared HTML->Markdown path can reuse it."""
    data = api({
        "action": "parse",
        "page": title,
        "prop": "text|categories|revid",
        "redirects": "1",
    })
    if "error" in data:
        log(f"    ! {title}: {data['error'].get('info', 'error')}")
        return None
    parse = data.get("parse", {})
    return {
        "title": parse.get("title", title),
        "pageid": parse.get("pageid"),
        "revid": parse.get("revid"),
        "html": parse.get("text", ""),
        "categories": [c.get("category", "") for c in parse.get("categories", [])],
        "url": "https://wiki.smartsimple.com/wiki/"
               + urllib.parse.quote(title.replace(" ", "_")),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--category", action="append", default=None,
                    help="Category to harvest (repeatable). Defaults to the "
                         "consultant-relevant set.")
    ap.add_argument("--all", action="store_true", help="Harvest every content page")
    ap.add_argument("--limit", type=int, default=2500)
    ap.add_argument("--delay", type=float, default=0.2, help="Seconds between page fetches")
    ap.add_argument("--out", default=os.path.join(RAW_DIR, "smartwiki"))
    args = ap.parse_args()

    ensure_dir(args.out)

    if args.all:
        log("Listing all SmartWiki content pages ...")
        titles = all_pages(args.limit)
    else:
        cats = args.category or DEFAULT_CATEGORIES
        titles = []
        for cat in cats:
            log(f"Listing category: {cat}")
            try:
                found = category_members(cat, args.limit)
            except Exception as exc:
                log(f"  ! {cat}: {exc}")
                continue
            log(f"  {len(found)} pages")
            titles.extend(found)

    # Stable de-duplication.
    seen: set[str] = set()
    titles = [t for t in titles if not (t in seen or seen.add(t))][: args.limit]
    log(f"Fetching {len(titles)} pages ...")

    pages = []
    for i, title in enumerate(titles, 1):
        if i % 25 == 0 or i == 1:
            log(f"  {i}/{len(titles)}")
        try:
            page = fetch_page(title)
        except Exception as exc:
            log(f"    ! {title}: {exc}")
            continue
        if page:
            pages.append(page)
        time.sleep(args.delay)

    target = os.path.join(args.out, "pages.json")
    with open(target, "w", encoding="utf-8") as fh:
        json.dump(pages, fh, indent=1, sort_keys=True, ensure_ascii=False)
    log(f"Done: {len(pages)} pages -> {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
