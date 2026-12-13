# backend/app/features/genres/normalizer.py
import re
from typing import Any, List

_CANONICAL_GENRE_MAP = {
    "thrillers": "Thriller",
    "thriller": "Thriller",
    "suspense": "Thriller",
    "mysteries": "Mystery",
    "mystery": "Mystery",
    "detective": "Mystery",
    "biographies": "Biography",
    "biography": "Biography",
    "biography & autobiography": "Biography",
    "autobiography": "Autobiography",
    "memoirs": "Memoir",
    "memoir": "Memoir",
    "classics": "Classic",
    "classic": "Classic",
    "essays": "Essay",
    "essay": "Essay",
    "histories": "History",
    "history": "History",
    "poems": "Poetry",
    "poetry": "Poetry",
    "short stories": "Short Story",
    "short story": "Short Story",
    "comics & graphic novels": "Graphic Novel",
    "graphic novels": "Graphic Novel",
    "graphic novel": "Graphic Novel",
    "science fiction": "Sci-Fi",
    "sci fi": "Sci-Fi",
    "sci-fi": "Sci-Fi",
    "young adult fiction": "Young Adult",
    "young adult": "Young Adult",
    "juvenile fiction": "Children",
    "literary criticism": "Literary Criticism",
    "literary fiction": "Literary Fiction",
    "historical fiction": "Historical Fiction",
    "psychological fiction": "Psychological Fiction",
    "self help": "Self-Help",
    "self-help": "Self-Help",
    "novels": "Novel",
    "novel": "Novel",
    "romances": "Romance",
    "romance": "Romance",
    "fantasies": "Fantasy",
    "fantasy": "Fantasy",
    "horrors": "Horror",
    "horror": "Horror",
    "philosophies": "Philosophy",
    "philosophy": "Philosophy",
    "psychologies": "Psychology",
    "psychology": "Psychology",
}

_IGNORED_GENRES = {"general", "misc", "miscellaneous", "uncategorized"}


def normalize_genre_name(raw: str) -> str:
    """Normalize a single genre/category label into a clean canonical form."""
    cleaned = re.sub(r"\s+", " ", raw.strip())
    if not cleaned:
        return ""
    lower = cleaned.lower()
    if lower in _IGNORED_GENRES:
        return ""
    if lower in _CANONICAL_GENRE_MAP:
        return _CANONICAL_GENRE_MAP[lower]
    return cleaned


def normalize_genre_list(genre_input: Any) -> List[str]:
    """Parse and deduplicate comma/slash-separated genre inputs."""
    if not genre_input:
        return []
    raw_items: List[str] = []
    if isinstance(genre_input, str):
        for part in re.split(r"[,/]", genre_input):
            if part.strip():
                raw_items.append(part.strip())
    elif isinstance(genre_input, (list, set, tuple)):
        for item in genre_input:
            for part in re.split(r"[,/]", str(item)):
                if part.strip():
                    raw_items.append(part.strip())

    seen_lower = set()
    result: List[str] = []
    for item in raw_items:
        norm = normalize_genre_name(item)
        if not norm:
            continue
        key = norm.lower()
        if key not in seen_lower:
            seen_lower.add(key)
            result.append(norm)
    return result
