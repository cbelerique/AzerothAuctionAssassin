#!/usr/bin/env python3
"""Convert harvested raw JSON into the Markdown corpus, manifest and index.

Deterministic and offline: run it as often as you like, it only rewrites files
whose content actually changed, so `git diff` after a re-sync shows exactly
what SmartSimple edited.
"""

from __future__ import annotations

import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ss_common import (  # noqa: E402
    ARTICLES_DIR, RAW_DIR, ROOT, ensure_dir, front_matter, html_to_markdown,
    log, slugify, write_if_changed,
)

MANIFEST = os.path.join(ROOT, "kb", "manifest.jsonl")
INDEX = os.path.join(ROOT, "kb", "INDEX.md")

# SmartWiki wraps content in chrome that adds noise to every single page.
WIKI_NOISE = re.compile(
    r"^\s*(Jump to:? navigation.*|Retrieved from .*|Categories?:.*|"
    r"This page was last (edited|modified).*|Navigation menu|Personal tools|"
    r"Privacy policy|About SmartWiki|Disclaimers)\s*$",
    re.IGNORECASE | re.MULTILINE,
)


def load(path: str):
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def summarize(body: str, limit: int = 200) -> str:
    """First real sentence-ish chunk of prose, for the index one-liners."""
    for line in body.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "|", "-", "*", ">", "!", "```")):
            continue
        line = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", line)
        line = re.sub(r"[*`_]", "", line).strip()
        if len(line) < 25:
            continue
        return (line[: limit - 1] + "…") if len(line) > limit else line
    return ""


def build_supporthub(records: list[dict]) -> list[dict]:
    raw = load(os.path.join(RAW_DIR, "supporthub", "articles.json"))
    if raw is None:
        log("! no Support Hub data (run harvest_zendesk.py)")
        return records

    cats = {c["id"]: c for c in (load(os.path.join(RAW_DIR, "supporthub", "categories.json")) or [])}
    secs = {s["id"]: s for s in (load(os.path.join(RAW_DIR, "supporthub", "sections.json")) or [])}

    log(f"Support Hub: {len(raw)} articles")
    written = 0
    for art in raw:
        if art.get("draft"):
            continue
        sec = secs.get(art.get("section_id"), {})
        cat = cats.get(sec.get("category_id"), {})
        section_name = sec.get("name", "Uncategorized")
        category_name = cat.get("name", "Uncategorized")

        body = html_to_markdown(art.get("body") or "", "https://supporthub.smartsimple.com/")
        title = (art.get("title") or "Untitled").strip()

        meta = {
            "id": art.get("id"),
            "source": "supporthub",
            "title": title,
            "category": category_name,
            "section": section_name,
            "labels": art.get("label_names") or [],
            "url": art.get("html_url", ""),
            "updated": (art.get("updated_at") or "")[:10],
        }
        rel = os.path.join("supporthub", slugify(section_name),
                           f"{art.get('id')}-{slugify(title)}.md")
        path = os.path.join(ARTICLES_DIR, rel)
        content = f"{front_matter(meta)}\n\n# {title}\n\n{body}\n"
        if write_if_changed(path, content):
            written += 1

        records.append({
            "path": os.path.join("kb", "articles", rel),
            "title": title,
            "source": "supporthub",
            "category": category_name,
            "section": section_name,
            "labels": meta["labels"],
            "url": meta["url"],
            "updated": meta["updated"],
            "words": len(body.split()),
            "summary": summarize(body),
        })
    log(f"  {written} files written/updated")
    return records


def build_smartwiki(records: list[dict]) -> list[dict]:
    raw = load(os.path.join(RAW_DIR, "smartwiki", "pages.json"))
    if raw is None:
        log("! no SmartWiki data (run harvest_wiki.py)")
        return records

    log(f"SmartWiki: {len(raw)} pages")
    written = 0
    for page in raw:
        title = (page.get("title") or "Untitled").strip()
        body = html_to_markdown(page.get("html") or "", "https://wiki.smartsimple.com/")
        body = WIKI_NOISE.sub("", body)
        body = re.sub(r"\n{3,}", "\n\n", body).strip()
        if len(body.split()) < 20:  # stubs and redirects carry no value
            continue

        cats = [c.replace("_", " ") for c in (page.get("categories") or [])]
        primary = cats[0] if cats else "Uncategorized"

        meta = {
            "id": page.get("pageid"),
            "source": "smartwiki",
            "title": title,
            "category": primary,
            "labels": cats,
            "url": page.get("url", ""),
        }
        rel = os.path.join("smartwiki", slugify(primary), f"{slugify(title)}.md")
        path = os.path.join(ARTICLES_DIR, rel)
        content = f"{front_matter(meta)}\n\n# {title}\n\n{body}\n"
        if write_if_changed(path, content):
            written += 1

        records.append({
            "path": os.path.join("kb", "articles", rel),
            "title": title,
            "source": "smartwiki",
            "category": primary,
            "section": "",
            "labels": cats,
            "url": meta["url"],
            "updated": "",
            "words": len(body.split()),
            "summary": summarize(body),
        })
    log(f"  {written} files written/updated")
    return records


def build_curated(records: list[dict]) -> list[dict]:
    """Index the hand-written reference/ and playbooks/ alongside official docs."""
    for folder, kind in (("reference", "reference"), ("playbooks", "playbook"),
                         ("notes", "notes")):
        base = os.path.join(ROOT, folder)
        for dirpath, _, files in os.walk(base):
            for name in sorted(files):
                if not name.endswith(".md"):
                    continue
                full = os.path.join(dirpath, name)
                rel = os.path.relpath(full, ROOT)
                with open(full, "r", encoding="utf-8") as fh:
                    text = fh.read()
                title = name[:-3].replace("-", " ").title()
                for line in text.splitlines():
                    if line.startswith("# "):
                        title = line[2:].strip()
                        break
                records.append({
                    "path": rel,
                    "title": title,
                    "source": kind,
                    "category": os.path.basename(dirpath) if dirpath != base else kind,
                    "section": "",
                    "labels": [],
                    "url": "",
                    "updated": "",
                    "words": len(text.split()),
                    "summary": summarize(text),
                })
    return records


def write_outputs(records: list[dict]) -> None:
    records.sort(key=lambda r: (r["source"], r["category"], r["title"]))

    ensure_dir(os.path.dirname(MANIFEST))
    with open(MANIFEST, "w", encoding="utf-8") as fh:
        for rec in records:
            fh.write(json.dumps(rec, sort_keys=True, ensure_ascii=False) + "\n")
    log(f"manifest: {len(records)} entries -> {MANIFEST}")

    lines = [
        "# SmartSimple KB — Index",
        "",
        "Generated by `scripts/build_index.py`. Do not edit by hand.",
        "Search instead of reading this file: `./bin/kb search <terms>`.",
        "",
        f"**{len(records)} documents**",
        "",
    ]
    by_source: dict[str, dict[str, list[dict]]] = {}
    for rec in records:
        by_source.setdefault(rec["source"], {}).setdefault(rec["category"], []).append(rec)

    for source in sorted(by_source):
        lines += [f"## {source}", ""]
        for cat in sorted(by_source[source]):
            items = by_source[source][cat]
            lines += [f"### {cat} ({len(items)})", ""]
            for rec in items:
                lines.append(f"- [{rec['title']}]({os.path.relpath(rec['path'], 'kb')})")
            lines.append("")

    write_if_changed(INDEX, "\n".join(lines))
    log(f"index -> {INDEX}")


def main() -> int:
    records: list[dict] = []
    records = build_supporthub(records)
    records = build_smartwiki(records)
    records = build_curated(records)
    if not records:
        log("Nothing to index. Run the harvesters first.")
        return 1
    write_outputs(records)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
