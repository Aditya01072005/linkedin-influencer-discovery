"""Validate claims against field-specific evidence from one profile."""
from __future__ import annotations

import re
import unicodedata
from typing import Dict, List, Tuple

from ..analysis.signals import clean_organisation, detect_indicators, headline_parts, parse_headline


def _norm(value: str) -> str:
    text = unicodedata.normalize("NFKC", value).casefold().replace("&", " and ")
    return " ".join(re.findall(r"\w+\+?", text))


def _phrase(value: str) -> str:
    text = _norm(value)
    for pattern, replacement in (
        (r"\bk 12\b", "k12"), (r"\bex\b", "former"),
        (r"\bhead of school\b", "school head"),
        (r"\b(?:working|work) with\b", "works with"),
        (r"\bselling to\b", "sells to"), (r"\bmentors? (?:to )?", "mentor "),
        (r"\bacademic director\b", "director academics"),
        (r"\bteacher grade (\d+) (\w+)\b", r"grade \1 \2 teacher"),
        (r"\bconsulting\b", "consultant"),
        (r"\b(\d+) plus\b", r"\1+"),
    ):
        text = re.sub(pattern, replacement, text)
    return text.strip()


def _contains(text: str, claim: str) -> bool:
    return bool(claim) and f" {claim} " in f" {text} "


def _supported(claim: str, evidence: list[str]) -> bool:
    if not claim or claim in {"n a", "na", "synthetic", "unknown", "none"}:
        return False
    for text in evidence:
        if _contains(text, claim):
            before = (" " + text + " ").split(" " + claim + " ", 1)[0].strip()
            if re.search(r"\b(former|retired|assistant|vice|deputy|aspiring|not|no|our|their)(?: school)?$", before):
                continue
            if re.search(r"\b(to|with|for)$", before) and not claim[0].isdigit():
                continue
            if claim == "principal" and not re.match(r"^(?:school )?principal(?:$| at | of )", text):
                continue
            return True
        if claim in {"works with multiple schools", "multiple schools"} and re.search(
                r"\bworks with (?:[2-9]|[1-9]\d+)\+? (?:cbse |k12 )?schools\b", text):
            return True
        if claim in {"cbse consultant", "ib consultant", "icse consultant", "igcse consultant"}:
            if _contains(text, claim.split()[0]) and _contains(text, "consultant"):
                return True
    return False


def check_claims(llm_row: Dict, source: str, comments=()) -> Tuple[Dict, List[str]]:
    """Keep shorter supported phrases, without pooling words across unrelated claims."""
    row = dict(llm_row)
    dropped = []
    parts = headline_parts(source)
    # Only explicit self-descriptions can supplement the headline.
    for comment in comments:
        match = re.match(r"^\s*(?:I am |I'm |As an? )([^,;.!?]+)", comment, re.I)
        if match:
            parts.append(re.sub(r"^an? ", "", match[1], flags=re.I))
    fields = [parse_headline(text) for text in [source, *parts]]
    roles = [_phrase(f["current_role"]) for f in fields if f["current_role"]]
    evidence = [_phrase(part) for part in parts] + roles
    for text in evidence.copy():
        # Omitting a specialisation is safe. Keep the count and its unit together.
        general = re.sub(r"(\d+\+?) (?:cbse|icse|k12) schools\b", r"\1 schools", text)
        general = general.replace("school improvement consultant", "school consultant")
        if general != text:
            evidence.append(general)
            if text in roles:
                roles.append(general)
    for key in ("current_role", "organisation", "location"):
        value = (row.get(key) or "").strip()
        if not value:
            continue
        if key == "current_role":
            claim = _phrase(value)
            ok = bool(parse_headline(value)["current_role"]) and _supported(claim, roles)
        elif key == "organisation":
            value = clean_organisation(value, require_capital=False)
            ok = any(_contains(_norm(f[key]), _norm(value)) for f in fields)
        else:
            ok = any(_norm(value) in [_norm(f[key]), *map(_norm, f[key].split(","))]
                     for f in fields if f[key] and _norm(value))
        if not ok:
            dropped.append(f"{key}: {row[key]} not supported by profile")
        row[key] = value if ok else ""

    labels, _ = detect_indicators(source)
    kept = []
    for value in row.get("indicators") or []:
        if value in labels or _supported(_phrase(value), evidence):
            kept.append(value)
        elif value:
            dropped.append(f"indicator: {value} not supported by profile")
    row["indicators"] = kept
    explanation = row.get("explanation", "")
    if explanation:
        # Every clause must be grounded, including quantities and qualifiers.
        text = re.sub(r"^(?:(?:they|this person|the profile) (?:is |are )?)?(?:an? )?", "",
                      explanation.strip(), flags=re.I)
        clauses = re.split(r"[,;.]\s+|\s+(?:and|who)\s+", text, flags=re.I)
        if not (_supported(_phrase(text), evidence) or all(_supported(_phrase(c), evidence) for c in clauses)):
            dropped.append("explanation: unsupported by profile")
            row["explanation"] = ""
    return row, dropped
