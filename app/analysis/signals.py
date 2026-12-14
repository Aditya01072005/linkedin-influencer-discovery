"""Explainable school-ecosystem indicators + light headline parsing.

These signals are ONE of three ranking components (weight W_RULES). They make the output
explainable ("Former principal", "Works with multiple schools"), while semantic matching is
done by embeddings and the LLM, so ranking never depends on exact keywords alone.
"""
from __future__ import annotations

import re
from typing import Dict, List, Tuple

# indicator label -> (regex, weight 0-1)
INDICATORS: Dict[str, Tuple[str, float]] = {
    "Former principal / head of school": (r"\b(ex[- ]?|(?:former|retired)\s+)(principal|head\s*(of\s*)?school|headmaster|headmistress|vice[- ]principal)\b", 1.0),
    "Principal / head of school": (r"\b(principal|head\s*of\s*school|headmaster|headmistress)\b", 0.85),
    "School owner / trustee / chair": (r"\b(trustee|owner|chair(man|person|woman)?|managing\s+trustee|correspondent|board\s+member)\b", 0.95),
    "School director / academic leadership": (r"\b(director|dean|chief academic officer|academic\s+head|head\s*-?\s*academics|superintendent)\b", 0.8),
    "Education consultant / advisor": (r"\b(consultant|advisor|adviser|advisory|coach|mentor)\b", 0.8),
    "Education entrepreneur": (r"\b(edupreneur|edu[- ]?entrepreneur|founder|co[- ]?founder)\b", 0.7),
    "Works with multiple schools / network": (r"(\b(?:[2-9]|[1-9]\d+)\+?\s*(?:(?:cbse|k-?12|icse)\s+)?(?:schools|campuses|institutions)\b)|\b(school\s+(network|group|chain)s?|chain\s+of\s+schools|across\s+schools|multiple\s+schools)\b", 1.0),
    "School partnerships / K12 sales": (r"\b(school\s+partnerships?|(?:k-?12|edtech|school)\s+sales|school\s+relations)\b", 0.75),
    "Curriculum / accreditation (CBSE, IB, ICSE, Cambridge)": (r"\b(cbse|icse|ib\b|cambridge|igcse|accreditation|curriculum)\b", 0.6),
}

EDU_CONTEXT = re.compile(r"\b(school|schools|k-?12|education|educat\w+|academ\w+|edtech|edupreneur|campuses|campus|cbse|icse|preschool|curriculum|schooling|headmaster|headmistress)\b", re.I)
NEGATIVE = re.compile(r"\b(student|intern(ship)?s?|looking\s+for|open\s+to\s+work|fresher|aspiring)\b", re.I)
_COMPILED = {k: (re.compile(p, re.I), w) for k, (p, w) in INDICATORS.items()}


_PRINCIPAL = re.compile(
    r"^(?:(?:ex[- ]?|former |retired )?(?:(?:school|vice|assistant|deputy|high|primary|secondary)[ -])*)"
    r"(?:principal|headmaster|headmistress|head of school)(?=$|[,(&/]|\s+(?:at\b|of\b|@|[-&(/]|working\b))", re.I
)
_ROLE = re.compile(
    r"\b(principal|headmaster|headmistress|teacher|educator|student|intern|consultant|advisor|adviser|"
    r"coach|mentor|founder|owner|chair(?:person|man|woman)?|trustee|correspondent|director|head|dean|"
    r"manager|officer|executive|engineer|developer|entrepreneur|edupreneur|ceo|vp|lead|trainer|"
    r"superintendent|board member|freelancer|writer|recruiter|analyst|specialist|professor)\b", re.I
)
_ORG = re.compile(r"\b(schools?|academy|university|college|trust|group|foundation|institutions?|ltd|inc|bank|company|corp)\b", re.I)
_PLACES = set("india|delhi|new delhi|delhi ncr|ncr|noida|gurgaon|gurugram|pune|mumbai|navi mumbai|"
              "bengaluru|bangalore|chennai|kolkata|hyderabad|jaipur|ahmedabad|lucknow|chandigarh|"
              "kochi|indore|bhopal|patna|nagpur|coimbatore|maharashtra|karnataka|tamil nadu|"
              "telangana|gujarat|kerala|rajasthan|uttar pradesh|west bengal|haryana|punjab|"
              "london|uk|usa|new york|dubai|uae|singapore".split("|"))


def _place(text: str) -> bool:
    return all(part.strip().casefold() in _PLACES for part in text.split(","))


def clean_organisation(value: str, *, require_capital: bool = True) -> str:
    """Discard placeholders, qualifications, activities and additional titles."""
    value = re.sub(r"\(\s*synthetic\s*\)", "", value, flags=re.I).strip()
    name = value.split("(")[0].strip()
    if ((require_capital and not re.search(r"[A-Z]", name)) or _ROLE.search(name) or _place(name)
            or name.casefold() in {"group", "trust", "foundation", "inc", "ltd", "company", "university"}
            or re.search(r"\b(working|works|selling|serving|supporting|seeking|looking|helping|multiple|"
                         r"across|saas|platform|partnerships|sales|internships|\d+\+? schools|synthetic|"
                         r"grade|class|mathematics|degree|diploma|certified|certification)\b", name, re.I)
            or re.match(r"^(?:school|education|academic|k-?12|\d+\+?\s|n/?a\b|none\b|unknown\b|"
                        r"not (?:available|applicable|specified)|(?:b|m)\.?\s*(?:tech|ed|sc|ba|com|a)\b|"
                        r"ph\.?d\b|bachelor|master\b|\w+ing\s+(?:to|with|for))", name, re.I)):
        return ""
    return value


def headline_parts(text: str) -> List[str]:
    return [part.strip() for part in re.split(r"[|\u2022\u00b7]", text or "") if part.strip()]


def _split_title(text: str) -> Tuple[str, str]:
    # Preserve parenthetical qualifiers, including nested lists.
    depth = 0
    for i, char in enumerate(text):
        if char == "(":
            depth += 1
        elif char == ")":
            depth = max(0, depth - 1)
        elif not depth and (char in ",@" or text[i:i+4].lower() == " at "):
            return text[:i].strip(), text[i + (4 if char == " " else 1):].strip()
    return text, ""


def parse_headline(headline: str) -> Dict[str, str]:
    parts = headline_parts(headline)
    first = parts[0] if parts else ""
    role, org = _split_title(first)
    if not org and len(parts) > 1 and _ROLE.search(role):
        second_role, second_org = _split_title(parts[1])
        if _ROLE.search(second_role):
            org = second_org
    loc = ""
    for part in reversed(parts):
        candidate = re.split(r"\b(?:in|across|based at)\s+", part, flags=re.I)[-1].strip(" .")
        if _place(candidate):
            loc = candidate
            break
    if _place(org):
        loc, org = loc or org, ""
    if _ORG.search(role) and not _ROLE.search(role) and _ROLE.search(org):
        role, org = org, role
    if not _ROLE.search(role) or re.match(r"(?:looking|seeking|open to|helping|working with|aspiring)\b", role, re.I):
        org = role if _ORG.search(role) and not _ROLE.search(role) and not _place(role) else ""
        role = ""
    if not role and len(parts) > 1 and _ROLE.search(parts[1]) and org:
        role = parts[1]
    if not org and len(parts) > 1 and _ORG.search(parts[1]):
        org = parts[1]
    org = clean_organisation(org)
    if re.search(r"\b(?:to|with|for|our|the|a) principal\b", role, re.I) and not _PRINCIPAL.match(role):
        role = ""
    return {"current_role": role, "organisation": org, "location": loc}


def detect_indicators(text: str) -> Tuple[List[str], float]:
    """Only explicit headline titles can establish leadership."""
    parts = headline_parts(text)
    titles = [_split_title(part)[0] for part in parts]
    edu = bool(EDU_CONTEXT.search(text or ""))
    school_org = EDU_CONTEXT.search(parse_headline(text)["organisation"])
    labels, weights = [], []
    for label, (rx, w) in _COMPILED.items():
        if label in ("Former principal / head of school", "Principal / head of school"):
            if not any(_PRINCIPAL.match(t) and rx.search(t) for t in titles):
                continue
            if label.startswith("Principal") and "Former principal / head of school" in labels:
                continue
        elif label.startswith(("School owner", "School director", "Education ")):
            for title, part in zip(titles, parts):
                match = rx.search(title)
                if not match or re.search(r"\b(to|with|for|our|the|aspiring|seeking|helping)\s+$",
                                          title[:match.start()], re.I):
                    continue
                if (EDU_CONTEXT.search(part) or school_org or _PRINCIPAL.match(title)
                        or re.search(r"\b(?:mentor|coach) to (?:school )?principals\b", title, re.I)):
                    break
            else:
                continue
        elif not rx.search(text or ""):
            continue
        elif not edu:
            w *= 0.35
        labels.append(label)
        weights.append(w)
    if not weights:
        score = 0.15 if edu else 0.0
    else:
        top = sorted(weights, reverse=True)
        score = min(1.0, top[0] + 0.15 * sum(top[1:3]))
    if NEGATIVE.search(text or ""):
        score *= 0.4
    return labels, round(score, 3)
