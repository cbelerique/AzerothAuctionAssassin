#!/usr/bin/env python3
"""Self-test for the KB pipeline. Runs offline against synthetic payloads.

    python3 scripts/selftest.py

Checks the conversion and indexing behaviour that a live re-sync depends on,
so a broken harvest is caught before it overwrites a good corpus.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
FAILURES: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"  ok   {label}")
    else:
        print(f"  FAIL {label} {detail}")
        FAILURES.append(label)


def main() -> int:
    tmp = tempfile.mkdtemp(prefix="sskb-selftest-")
    try:
        raw_zd = os.path.join(tmp, "kb", "_raw", "supporthub")
        raw_wk = os.path.join(tmp, "kb", "_raw", "smartwiki")
        os.makedirs(raw_zd)
        os.makedirs(raw_wk)
        os.makedirs(os.path.join(tmp, "reference"))

        json.dump([{"id": 1, "name": "Configuration"}],
                  open(os.path.join(raw_zd, "categories.json"), "w"))
        json.dump([{"id": 10, "category_id": 1, "name": "Custom Fields"}],
                  open(os.path.join(raw_zd, "sections.json"), "w"))
        json.dump([
            {"id": 777, "section_id": 10, "draft": False,
             "title": "Display Settings Reference",
             "html_url": "https://supporthub.smartsimple.com/hc/en-us/articles/777",
             "updated_at": "2025-06-11T14:00:00Z", "label_names": ["fields"],
             "body": "<h2>Settings</h2><p>Controls <strong>arrangement</strong>.</p>"
                     "<table><tr><th>Setting</th><th>Effect</th></tr>"
                     "<tr><td>Read Only</td><td>Prevents change</td></tr></table>"},
            {"id": 778, "section_id": 10, "draft": True,
             "title": "Draft", "body": "<p>should be skipped</p>"},
        ], open(os.path.join(raw_zd, "articles.json"), "w"))
        json.dump([
            {"title": "Visibility Condition", "pageid": 42, "revid": 9,
             "url": "https://wiki.smartsimple.com/wiki/Visibility_Condition",
             "categories": ["Custom Fields"],
             "html": "<p>The <b>Visibility Condition</b> decides whether a field "
                     "renders. It is evaluated every time the page is drawn for "
                     "a user and shares syntax with the Edit Condition.</p>"
                     "<p>Jump to: navigation</p>"},
            {"title": "Stub", "pageid": 2, "revid": 1, "url": "x",
             "categories": [], "html": "<p>tiny</p>"},
        ], open(os.path.join(raw_wk, "pages.json"), "w"))

        env = dict(os.environ, SSKB_ROOT=tmp)
        run = subprocess.run([sys.executable, os.path.join(HERE, "build_index.py")],
                             env=env, capture_output=True, text=True)
        check("build_index exits 0", run.returncode == 0, run.stderr[-400:])

        zd = os.path.join(tmp, "kb", "articles", "supporthub", "custom-fields",
                          "777-display-settings-reference.md")
        wk = os.path.join(tmp, "kb", "articles", "smartwiki", "custom-fields",
                          "visibility-condition.md")
        check("support hub article written", os.path.exists(zd))
        check("smartwiki page written", os.path.exists(wk))

        drafts = [f for _, _, fs in os.walk(tmp) for f in fs if "draft" in f.lower()]
        check("draft article skipped", not drafts, str(drafts))
        stubs = [f for _, _, fs in os.walk(tmp) for f in fs if f.startswith("stub")]
        check("short stub skipped", not stubs, str(stubs))

        if os.path.exists(zd):
            body = open(zd, encoding="utf-8").read()
            check("front matter present", body.startswith("---\n"))
            check("table converted", "| Setting | Effect |" in body)
            check("bold converted", "**arrangement**" in body)
            check("source url captured", "articles/777" in body)
        if os.path.exists(wk):
            body = open(wk, encoding="utf-8").read()
            check("wiki chrome stripped", "Jump to" not in body)
            check("wiki prose kept", "Visibility Condition" in body)

        manifest = os.path.join(tmp, "kb", "manifest.jsonl")
        check("manifest written", os.path.exists(manifest))
        if os.path.exists(manifest):
            rows = [json.loads(l) for l in open(manifest, encoding="utf-8") if l.strip()]
            check("manifest has both sources",
                  {r["source"] for r in rows} >= {"supporthub", "smartwiki"})
            check("manifest rows carry summaries",
                  all("summary" in r for r in rows))

        before = {p: os.path.getmtime(os.path.join(d, p))
                  for d, _, fs in os.walk(os.path.join(tmp, "kb", "articles"))
                  for p in fs}
        second = subprocess.run([sys.executable, os.path.join(HERE, "build_index.py")],
                                env=env, capture_output=True, text=True)
        after = {p: os.path.getmtime(os.path.join(d, p))
                 for d, _, fs in os.walk(os.path.join(tmp, "kb", "articles"))
                 for p in fs}
        check("rebuild is idempotent", before == after and second.returncode == 0)

        kb_bin = os.path.join(os.path.dirname(HERE), "bin", "kb")
        search = subprocess.run([sys.executable, kb_bin, "search", "read only prevents"],
                                env=env, capture_output=True, text=True)
        check("kb search finds the article",
              "display-settings-reference" in search.stdout, search.stdout[:200])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print()
    if FAILURES:
        print(f"{len(FAILURES)} check(s) failed.")
        return 1
    print("All checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
