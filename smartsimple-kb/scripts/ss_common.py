"""Shared helpers for SmartSimple KB harvesting. Standard library only."""

from __future__ import annotations

import html
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

USER_AGENT = "smartsimple-kb-harvester/1.0 (+internal documentation mirror)"

# SSKB_ROOT lets the self-test point the pipeline at a throwaway directory.
ROOT = os.environ.get("SSKB_ROOT") or os.path.dirname(
    os.path.dirname(os.path.abspath(__file__)))
RAW_DIR = os.path.join(ROOT, "kb", "_raw")
ARTICLES_DIR = os.path.join(ROOT, "kb", "articles")


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def fetch_json(url: str, retries: int = 4, timeout: int = 60):
    """GET a URL and parse JSON, with exponential backoff on transient errors."""
    delay = 2.0
    last = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
            })
            ctx = ssl.create_default_context()
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                return json.loads(resp.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as exc:
            # 4xx other than 429 will not improve on retry.
            if exc.code != 429 and 400 <= exc.code < 500:
                raise
            last = exc
        except Exception as exc:  # network/TLS/timeouts
            last = exc
        if attempt < retries:
            log(f"    retry {attempt + 1}/{retries} after {delay:.0f}s ({last})")
            time.sleep(delay)
            delay *= 2
    raise RuntimeError(f"failed to fetch {url}: {last}")


def slugify(text: str, maxlen: int = 70) -> str:
    text = html.unescape(text or "")
    text = re.sub(r"[^\w\s-]", "", text, flags=re.UNICODE).strip().lower()
    text = re.sub(r"[\s_-]+", "-", text)
    return (text[:maxlen].rstrip("-") or "untitled")


def ensure_dir(path: str) -> None:
    os.makedirs(path, exist_ok=True)


def write_if_changed(path: str, content: str) -> bool:
    """Write only when content differs, so re-syncs produce clean git diffs."""
    ensure_dir(os.path.dirname(path))
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as fh:
            if fh.read() == content:
                return False
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)
    return True


# --------------------------------------------------------------------------
# HTML -> Markdown
# --------------------------------------------------------------------------

_BLOCK_CLOSE = {
    "p", "div", "section", "article", "header", "footer",
    "ul", "ol", "table", "tr", "blockquote", "pre",
    "h1", "h2", "h3", "h4", "h5", "h6",
}


def html_to_markdown(raw: str, base_url: str = "") -> str:
    """Convert help-centre HTML into readable Markdown.

    Deliberately small: the goal is greppable, faithful prose, not a perfect
    renderer. Tables become pipe rows because field-settings docs lean on them.
    """
    if not raw:
        return ""

    from html.parser import HTMLParser

    class Converter(HTMLParser):
        def __init__(self) -> None:
            super().__init__(convert_charrefs=True)
            self.out: list[str] = []
            self.skip_depth = 0
            self.list_stack: list[dict] = []
            self.in_pre = False
            self.href: str | None = None
            self.link_text: list[str] = []
            self.row_cells: list[str] | None = None
            self.cell: list[str] | None = None
            self.table_rows: list[list[str]] = []
            self.header_row = False
            self.first_row = True

        # -- sinks ---------------------------------------------------------
        def emit(self, text: str) -> None:
            if self.skip_depth:
                return
            if self.cell is not None:
                self.cell.append(text)
            elif self.href is not None:
                self.link_text.append(text)
            else:
                self.out.append(text)

        def newline(self, count: int = 1) -> None:
            if self.skip_depth or self.cell is not None:
                return
            while self.out and self.out[-1] == "\n":
                if self.out.count("\n") and len(self.out) >= 2 and self.out[-2] == "\n":
                    break
                break
            self.out.append("\n" * count)

        # -- tags ----------------------------------------------------------
        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            if tag in ("script", "style", "noscript"):
                self.skip_depth += 1
                return
            if self.skip_depth:
                return

            if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
                self.newline(2)
                self.emit("#" * int(tag[1]) + " ")
            elif tag == "p":
                self.newline(2)
            elif tag == "br":
                self.emit("  \n")
            elif tag in ("strong", "b"):
                self.emit("**")
            elif tag in ("em", "i"):
                self.emit("*")
            elif tag == "code" and not self.in_pre:
                self.emit("`")
            elif tag == "pre":
                self.in_pre = True
                self.newline(2)
                self.emit("```\n")
            elif tag in ("ul", "ol"):
                self.list_stack.append({"type": tag, "n": 0})
                self.newline(2 if len(self.list_stack) == 1 else 1)
            elif tag == "li":
                self.newline(1)
                depth = max(0, len(self.list_stack) - 1)
                marker = "- "
                if self.list_stack and self.list_stack[-1]["type"] == "ol":
                    self.list_stack[-1]["n"] += 1
                    marker = f"{self.list_stack[-1]['n']}. "
                self.emit("  " * depth + marker)
            elif tag == "a":
                self.href = attrs.get("href")
                self.link_text = []
            elif tag == "img":
                alt = (attrs.get("alt") or "image").strip()
                src = attrs.get("src") or ""
                if src.startswith("/") and base_url:
                    src = urllib.parse.urljoin(base_url, src)
                self.emit(f"![{alt}]({src})")
            elif tag == "table":
                self.table_rows = []
                self.first_row = True
                self.newline(2)
            elif tag == "tr":
                self.row_cells = []
                self.header_row = False
            elif tag in ("td", "th"):
                self.cell = []
                if tag == "th":
                    self.header_row = True
            elif tag == "blockquote":
                self.newline(2)
                self.emit("> ")

        def handle_endtag(self, tag):
            if tag in ("script", "style", "noscript"):
                self.skip_depth = max(0, self.skip_depth - 1)
                return
            if self.skip_depth:
                return

            if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
                self.newline(2)
            elif tag == "p":
                self.newline(2)
            elif tag in ("strong", "b"):
                self.emit("**")
            elif tag in ("em", "i"):
                self.emit("*")
            elif tag == "code" and not self.in_pre:
                self.emit("`")
            elif tag == "pre":
                self.emit("\n```")
                self.in_pre = False
                self.newline(2)
            elif tag in ("ul", "ol"):
                if self.list_stack:
                    self.list_stack.pop()
                self.newline(1 if self.list_stack else 2)
            elif tag == "a":
                text = "".join(self.link_text).strip()
                href = self.href or ""
                self.href = None
                self.link_text = []
                if href.startswith("/") and base_url:
                    href = urllib.parse.urljoin(base_url, href)
                if text and href and not href.startswith("#"):
                    self.emit(f"[{text}]({href})")
                elif text:
                    self.emit(text)
            elif tag in ("td", "th"):
                if self.cell is not None and self.row_cells is not None:
                    cell = " ".join("".join(self.cell).split())
                    self.row_cells.append(cell.replace("|", "\\|"))
                self.cell = None
            elif tag == "tr":
                if self.row_cells:
                    self.table_rows.append(self.row_cells)
                    row = "| " + " | ".join(self.row_cells) + " |"
                    self.out.append("\n" + row)
                    if self.first_row:
                        sep = "| " + " | ".join("---" for _ in self.row_cells) + " |"
                        self.out.append("\n" + sep)
                        self.first_row = False
                self.row_cells = None
            elif tag == "table":
                self.newline(2)
            elif tag == "blockquote":
                self.newline(2)

        def handle_data(self, data):
            if self.skip_depth:
                return
            if self.in_pre:
                self.emit(data)
                return
            if not data.strip():
                # Preserve a single separating space between inline elements.
                if self.out and not self.out[-1].endswith((" ", "\n")):
                    self.emit(" ")
                return
            self.emit(re.sub(r"\s+", " ", data))

    conv = Converter()
    conv.feed(raw)
    text = "".join(conv.out)
    text = html.unescape(text)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def front_matter(meta: dict) -> str:
    """Emit deterministic YAML front matter (sorted keys, scalar values only)."""
    lines = ["---"]
    for key in sorted(meta):
        value = meta[key]
        if value is None or value == "" or value == []:
            continue
        if isinstance(value, list):
            value = ", ".join(str(v) for v in value)
        value = str(value).replace("\n", " ").strip()
        if re.search(r'[:#\[\]{}"\']', value):
            value = '"' + value.replace('"', '\\"') + '"'
        lines.append(f"{key}: {value}")
    lines.append("---")
    return "\n".join(lines)
