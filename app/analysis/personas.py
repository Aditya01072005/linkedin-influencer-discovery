"""Validate profile labels independently of the signals used for ranking."""
from __future__ import annotations

import re

from .embeddings import CONNECTED, CONSULTANT, LEADER, MULTIPLE, NETWORK, NOT_TARGET
from .signals import headline_parts, parse_headline


# Match roles within one headline segment. A school mentioned elsewhere cannot
# turn a technical director, product owner or management consultant into a target.
_SCHOOL = r"(?:schools?|preschools?|k-?12|education(?:al)? (?:trust|foundation)|academy)"
_TITLE = r"^(?:(?:former|retired|ex)[ -]?)?"
_LEADERSHIP = re.compile(
    _TITLE + r"(?:(?:(?:vice|deputy|assistant|high|primary|secondary|school)[ -])*"
    r"(?:principal|headmaster|headmistress|head of school|school head)"
    r"(?=$|[,&/(@]|\s+(?:at\b|of\b|and\b|[-&/(@]))"
    r"|(?:school|preschool|k-?12) (?:owner|director|trustee|chairperson|board member|superintendent)\b"
    r"|(?:managing |executive )?(?:director|owner|trustee|chairperson|chairman|board member|"
    r"chief academic officer|academic head|head of academics|superintendent)\b"
    r"(?!.{0,20}\b(?:engineering|technology|sales|marketing|software|product|it)\b)"
    r".*\b" + _SCHOOL + r"\b"
    r"|(?:academic director|director (?:of )?[- ]*academics|head of academics|chief academic officer)\b)"
)
_CONSULTING = re.compile(
    _TITLE + r"(?:(?:independent|senior|lead) )?"
    r"(?:(?:education(?:al)?|school|k-?12|curriculum|cbse|accreditation)\b"
    r".{0,65}\b(?:consultant|advisor|adviser)\b"
    r"|(?:consultant|advisor|adviser) (?:to|for|in|[-:]) (?:private )?(?:schools?|education|k-?12)\b"
    r"|consultant working with (?:\d+\+? )?(?:cbse |k-?12 )?schools\b)"
)
_NETWORK = re.compile(
    r"^(?:edupreneur|education(?:al)? entrepreneur|edtech founder)\b"
    r"|^(?:co[- ]?)?founder\b.*\b(?:education|edtech|schools?|preschools?|k-?12)\b"
    r"|\b(?:school|preschool) (?:network|chain|group|franchise) (?:expansion|head|manager|lead|director|professional)\b"
    r"|^(?:regional |national )?(?:head|manager|expansion head|lead)\b.*\b(?:school network|school chain|k-?12 franchise)\b"
)
_MULTIPLE = re.compile(
    r"\b(?:works? with|working with|advises?|serves?|serving|supporting|helping|selling to|sells to|"
    r"partnering with|partners with|across) (?:over )?"
    r"(?:(?:[2-9]|[1-9]\d+)\+? |multiple |many |several )?(?:k-?12 |cbse |icse )?"
    r"(?:schools|school chains|school groups|school boards|school networks)\b"
)
_CONNECTED = re.compile(
    r"\b(?:mentor(?:s|ing)?|coach(?:es|ing)?|advis(?:es|ing)|works? with|working with)"
    r"(?: to| for)? (?:\d+\+? )?(?:principals|school (?:principals|trustees|owners|decision[- ]makers))\b"
    r"|\bschool leadership (?:mentor|coach)\b"
)
_SEEKING = re.compile(r"\b(?:aspiring|seeking|looking for|job seeker|open to work|internships?|student|fresher)\b")
_ORG_TITLE = re.compile(r"(?:(?:managing|executive) )?(?:principal|director|trustee|owner|founder|chairperson)")
_AMBIGUOUS = {"consultant", "school leader", "education professional", "education leadership"}
_TECHNICAL = re.compile(r"\b(?:software|engineering|engineer|technology|developer|architect|product owner|it)\b")
_PRIORITY = ((LEADER, _LEADERSHIP), (CONSULTANT, _CONSULTING), (NETWORK, _NETWORK),
             (MULTIPLE, _MULTIPLE), (CONNECTED, _CONNECTED))


def headline_persona(headline: str) -> tuple[str, str]:
    """Return the most specific supported persona and an optional review reason."""
    text = " ".join(headline.casefold().split())
    parts = headline_parts(text)
    org = parse_headline(headline)["organisation"].casefold()
    candidates = set()
    uncertain = False
    for part in parts:
        if _SEEKING.search(part) or re.search(r"\b(?:not|never|no longer|hiring)\b", part):
            continue
        if _ORG_TITLE.fullmatch(part) or part in _AMBIGUOUS:
            if _ORG_TITLE.fullmatch(part) and re.search(r"\b" + _SCHOOL + r"\b", org):
                part += " at " + org
            else:
                uncertain = True
                continue
        for role in re.split(r"\s+(?:and|&)\s+(?=(?:school|education|former|principal|edupreneur)\b)", part):
            if _TECHNICAL.search(role):
                continue
            if re.match(r"^principal(?:\s+(?:at|of)\b|[, @/-])", role) and not re.search(r"\b" + _SCHOOL + r"\b", role):
                uncertain = True
                continue
            for persona, pattern in _PRIORITY:
                if pattern.search(role):
                    candidates.add(persona)

    selected = next((label for label, _ in _PRIORITY if label in candidates), NOT_TARGET)
    if len(candidates) > 1 or (candidates and (_SEEKING.search(text) or _TECHNICAL.search(text)
                                              or re.search(r"\bteacher\b", text))):
        return selected, "overlapping professional roles in headline; confirm primary persona"
    return selected, "ambiguous professional title in headline" if uncertain else ""
