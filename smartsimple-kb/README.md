# SmartSimple KB

A local, searchable mirror of the SmartSimple documentation plus curated
playbooks for implementation-consultant work — field and layout configuration,
permissions, variables, UTA design.

Built so an assistant can find the right passage **without reading the corpus
into context**: retrieval is a deterministic local script, not a model call.

## Quick start

```bash
cd smartsimple-kb
./bin/kb sync                      # pull the official docs (needs network)
./bin/kb search visibility condition read only
```

`sync` is the only step that touches the network. Everything after it is offline.

## Commands

| Command | Does |
| --- | --- |
| `kb search <terms>` | Ranked hits with the matching passage. Start here. |
| `kb show <path> --section "X"` | Print one heading block |
| `kb show <path> --grep "regex"` | Print only matching lines |
| `kb list [pattern] [--source S]` | Titles only |
| `kb toc` | Categories and counts |
| `kb stats` | Corpus size |
| `kb sync [--source S] [--all]` | Re-harvest and rebuild |

Useful flags: `-n` result count, `--source` to restrict
(`reference`, `playbook`, `notes`, `supporthub`, `smartwiki`), `--urls` to
print the canonical link for sharing.

## Layout

```
bin/kb                 retrieval CLI (stdlib Python, no dependencies)
scripts/
  harvest_zendesk.py   Support Hub via the public Help Center API
  harvest_wiki.py      SmartWiki via the MediaWiki API
  build_index.py       raw JSON -> Markdown corpus + manifest + index
  selftest.py          offline regression test for the pipeline
  ss_common.py         HTML->Markdown, fetch with backoff, shared helpers
kb/
  _raw/                harvested JSON (gitignored)
  articles/            generated Markdown, one file per article
  manifest.jsonl       one metadata row per document
  INDEX.md             generated map (search it, don't read it)
reference/             curated topic references — hand-written
playbooks/             curated procedures and decision trees — hand-written
notes/clients/         your per-client findings (template included)
```

`reference/`, `playbooks/` and `notes/` are hand-written and are **never
overwritten** by a sync. Only `kb/` is generated.

## Why it is shaped this way

- **The harvest is deterministic.** Both sources expose real APIs — Zendesk's
  Help Center API returns full article bodies, MediaWiki renders pages to HTML
  — so mirroring the KB costs zero model tokens. No scraping, no summarising,
  no drift.
- **Retrieval is a script.** Ranked search with passage snippets means a
  question is usually answered from the search output alone.
- **Writes are content-addressed.** `build_index.py` only rewrites files whose
  content changed, so re-syncing produces a `git diff` showing exactly what
  SmartSimple edited — the KB doubles as a change log for the product docs.
- **Curated beats raw for procedure.** Official articles describe settings;
  the playbooks encode the order to check them in. Curated pages rank first,
  official articles are the authority on product specifics.

## Keeping it current

Re-run `./bin/kb sync` periodically, then `git diff kb/articles` to see what
changed upstream. `python3 scripts/selftest.py` validates the pipeline offline
before you trust a sync that rewrote a lot of files.

Tune what SmartWiki pulls in `scripts/harvest_wiki.py` (`DEFAULT_CATEGORIES`),
or pass `--all` to mirror the whole wiki.

## Notes

This folder is self-contained and has no coupling to the rest of the
repository it currently sits in — copy the directory to move it into its own
repo. The assistant-facing entry point is the skill at
`.claude/skills/smartsimple/SKILL.md` in the repo root.
