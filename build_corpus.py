#!/usr/bin/env python3
"""Parse the official Gazette text of the Bharatiya Nyaya Sanhita, 2023 into sections.

Input : data/bns_raw.txt  (pdftotext of the eGazette PDF, English)
Output: data/bns.json     list of {act, number, title, text}

The BNSS and BSA gazettes are two-column and extract out of order, so they are not
parsed here; the handful of procedure sections the product needs are added by hand
in data/bnss_curated.json.

Source: Gazette of India, Extraordinary, Part II Section 1, 25 December 2023
        (eGazette 250883), the copy India Code publishes as Act 45 of 2023.
"""
import json
import re
from pathlib import Path

DATA = Path(__file__).parent / "data"
MAX_SEC = 358

FURNITURE = re.compile(
    r"^(GAZETTE OF INDIA|EXTRAORDINARY|PUBLISHED BY AUTHORITY|PART II|"
    r"Sec\.\s*1\]|\[PART II|______|MINISTRY OF|NEW DELHI|"
    r"REGD\.|REGISTERED NO|CG-DL|xxxGID|DL—|^\d{1,3}$|"
    r"^\d{1,3}\s+EXTRAORDINARY$|^\d{1,3}\s*\]|^_{5,})",
    re.I,
)


def clean_lines(raw: str):
    out = []
    for line in raw.split("\n"):
        st = line.strip()
        if not st:
            continue
        if FURNITURE.match(st):
            continue
        out.append(st)
    return out


def find_body_start(lines):
    """First line of section 1 in the body (not the arrangement index)."""
    for i, line in enumerate(lines):
        if re.match(r"^1\.[^A-Za-z]{0,4}\(1\)[^A-Za-z]{0,3}This Act may be called", line):
            return i
    return None


def parse_titles(lines, body_start):
    """'ARRANGEMENT OF SECTIONS' prints the number on its own line, then the
    title wrapped over the next lines. Walk it and stitch each title back up."""
    titles, current, buf = {}, None, []
    for line in lines[:body_start]:
        m = re.match(r"^(\d{1,3})\.$", line)
        if m:
            if current is not None and buf:
                titles[current] = " ".join(buf).strip().rstrip(".")
            n = int(m.group(1))
            current, buf = (n if 1 <= n <= MAX_SEC else None), []
            continue
        if current is not None:
            if re.match(r"^(CHAPTER|SECTION)", line):
                continue
            buf.append(line)
    if current is not None and buf:
        titles[current] = " ".join(buf).strip().rstrip(".")
    return titles


def parse_sections(lines, body_start):
    body = lines[body_start:]
    cuts, expect = [], 1
    for i, line in enumerate(body):
        m = re.match(r"^(\d{1,3})\.", line)
        if not m:
            continue
        n = int(m.group(1))
        if n == expect:
            cuts.append((n, i))
            expect += 1
        if expect > MAX_SEC:
            break
    sections = {}
    for k, (n, i) in enumerate(cuts):
        end = cuts[k + 1][1] if k + 1 < len(cuts) else len(body)
        sections[n] = "\n".join(body[i:end]).strip()
    return sections


def strip_marginal_note(text, title):
    """The PDF prints the marginal note after the body, wrapped over lines."""
    if not title:
        return text
    lines = text.split("\n")
    want = re.sub(r"[^a-z0-9]", "", title.lower())
    for take in range(1, min(7, len(lines))):
        got = re.sub(r"[^a-z0-9]", "", " ".join(lines[-take:]).lower())
        if got == want:
            return "\n".join(lines[:-take]).strip()

    # The marginal note is often abbreviated or wrapped oddly, so also drop trailing
    # lines that read like a note rather than a sentence: short, and no closing stop.
    trimmed = list(lines)
    while len(trimmed) > 2:
        last = trimmed[-1].strip()
        if len(last) <= 60 and not last.endswith((".", ";", ":", "?", "!", '"', "”", ")")):
            trimmed.pop()
            continue
        break
    return "\n".join(trimmed).strip()


def main():
    raw = (DATA / "bns_raw.txt").read_text(encoding="utf-8", errors="ignore")
    lines = clean_lines(raw)
    start = find_body_start(lines)
    if start is None:
        raise SystemExit("body start not found")
    titles = parse_titles(lines, start)
    side = DATA / "bns_titles.json"
    if side.exists():
        extra = {int(k): v for k, v in json.loads(side.read_text()).items()}
        for n, t in extra.items():
            if not titles.get(n):
                titles[n] = t
    sections = parse_sections(lines, start)

    rows = []
    for n in sorted(sections):
        text = strip_marginal_note(sections[n], titles.get(n, ""))
        rows.append({"act": "BNS", "number": str(n), "title": titles.get(n, ""), "text": text})

    # The PDF prints each section's marginal note at the foot of the previous
    # section's column, so strip the next section's note off the end too.
    def norm(t):
        return re.sub(r"[^a-z0-9]", "", t.lower())

    # chapter headings and the next section's note leak into titles
    for row in rows:
        row["title"] = re.sub(r"\.\s+(Of|OF)\s.*$", "", row["title"]).strip()

    for i, row in enumerate(rows):
        for j in (i + 1, i, i + 2):
            if j >= len(rows):
                continue
            want = norm(rows[j]["title"])
            if not want:
                continue
            lines = row["text"].split("\n")
            for take in range(1, min(8, len(lines))):
                if norm(" ".join(lines[-take:])) == want:
                    row["text"] = "\n".join(lines[:-take]).strip()
                    break

    SUBSTANTIVE = ("shall", "punish", "whoever", "commit", "imprison", "fine", "liable")

    def looks_like_note(block):
        if not block or len(block) > 6:
            return False
        if any(len(l) > 45 for l in block):
            return False
        joined = " ".join(block).lower()
        return not any(w in joined for w in SUBSTANTIVE)

    for row in rows:
        lines = [l.replace("\x0c", "").strip() for l in row["text"].split("\n")]
        junk = re.compile(r"^(THE\s*_{3,}|_{3,}|Sec\.|THE|SECTION)$")
        lines = [l for l in lines if l and not re.fullmatch(r"[_\s]+", l) and not junk.match(l)]
        # trailing marginal note that did not match the title exactly
        for take in range(min(6, len(lines) - 1), 1, -1):
            block = lines[-take:]
            if looks_like_note(block) and block[0][:1].isupper():
                lines = lines[:-take]
                break
        row["text"] = "\n".join(lines).strip()

    (DATA / "bns.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    holes = [n for n in range(1, MAX_SEC + 1) if n not in sections]
    no_title = [r["number"] for r in rows if not r["title"]]
    short = [r["number"] for r in rows if len(r["text"]) < 60]
    print(f"BNS sections={len(rows)} titles={len(titles)} holes={holes} "
          f"no_title={no_title[:10]} short={short[:10]}")


if __name__ == "__main__":
    main()
