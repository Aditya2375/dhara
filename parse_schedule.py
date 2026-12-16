#!/usr/bin/env python3
"""Parse the BNS First Schedule (classification of offences) from the NCRB copy.

Source: https://www.ncrb.mha.gov.in/uploads/SankalanPortal/ScheduleBNSS.html
        (National Crime Records Bureau, MHA - "Home of New Criminal Laws")
Output: data/first_schedule.json  [{section, sub, offence, punishment,
                                    cognizable, bailable, court}]
"""
import json
import re
from html import unescape
from pathlib import Path

DATA = Path(__file__).parent / "data"
SRC = DATA / "ScheduleBNS.html"

ROW = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S | re.I)
CELL = re.compile(r"<td[^>]*>(.*?)</td>", re.S | re.I)


def cell_text(html):
    txt = re.sub(r"<br\s*/?>", " ", html, flags=re.I)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = unescape(txt)
    return re.sub(r"\s+", " ", txt).strip()


def main():
    raw = SRC.read_text(encoding="utf-8", errors="ignore")
    rows = []
    for m in ROW.finditer(raw):
        cells = [cell_text(c) for c in CELL.findall(m.group(1))]
        if len(cells) < 5:
            continue
        sec = cells[0]
        mm = re.match(r"^(\d{1,3})\s*(?:\(\s*(\d+)\s*\))?$", sec)
        if not mm:
            continue
        rows.append(
            {
                "section": mm.group(1),
                "sub": mm.group(2) or "",
                "offence": cells[1],
                "punishment": cells[2],
                "cognizable": cells[3],
                "bailable": cells[4],
                "court": cells[5] if len(cells) > 5 else "",
            }
        )
    (DATA / "first_schedule.json").write_text(
        json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    secs = {int(r["section"]) for r in rows}
    print(f"rows={len(rows)} distinct_sections={len(secs)} "
          f"range={min(secs)}-{max(secs)}")
    missing = [n for n in range(1, 359) if n not in secs]
    print(f"sections with no row: {len(missing)} -> {missing[:25]}")
    for r in rows:
        if r["section"] in ("303", "318", "356"):
            print(r)


if __name__ == "__main__":
    main()
