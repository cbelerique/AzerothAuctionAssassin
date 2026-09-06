#!/usr/bin/env python3
"""Convert TradeSkillMaster LibBonusId's embedded Data.lua to JSON for AAA."""

import base64
import json
import re
import sys
import zlib
from pathlib import Path

import cbor2


if len(sys.argv) not in (2, 3):
    raise SystemExit(
        "Usage: import-libbonusid-data.py <LibBonusId/Data.lua> [output.json]"
    )

source_path = Path(sys.argv[1]).resolve()
output_path = (
    Path(sys.argv[2]).resolve()
    if len(sys.argv) == 3
    else Path(__file__).resolve().parents[1]
    / "StaticData"
    / "vendor_item_level_data.json"
)

source = source_path.read_text(encoding="utf-8")
match = re.search(r'^local DATA = "([^"]+)"', source, re.MULTILINE)
if not match:
    raise ValueError(f"No embedded LibBonusId data found in {source_path}")

compressed = base64.b64decode(match.group(1))
payload = cbor2.loads(zlib.decompress(compressed, -zlib.MAX_WBITS))
output_path.parent.mkdir(parents=True, exist_ok=True)
output_path.write_text(
    json.dumps(payload, separators=(",", ":")) + "\n", encoding="utf-8"
)
print(
    f"Imported LibBonusId build {payload.get('build')} data to {output_path} "
    f"({output_path.stat().st_size:,} bytes)"
)
