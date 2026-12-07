import re
from typing import List
import numpy as np
from app.services.embeddings.service import EmbeddingService

LEVELS = ["beginner", "intermediate", "advanced"]

FILLER_PATTERNS = [
    r"^(?:(?:okay|ok|great|awesome|understood|perfect|got it|alright)[,\.!\s]+)?(?:thank\s+you|thanks|i\s+appreciate)(?:\s+(?:very\s+much|so\s+much))?(?:\s+(?:for\s+(?:sharing\s+(?:that|your\s+thoughts?|your\s+experience|your\s+answer)|your\s+(?:answer|explanation|response|time)|the\s+(?:explanation|response|walkthrough)|walking\s+me\s+through\s+that|that)))?[,\.!\s-]*",
    r"^(?:(?:okay|ok|great|awesome|understood|perfect|got it|alright)[,\.!\s]+)?(?:that['’]?s\s+(?:great|interesting|helpful|insightful|good)|that\s+makes\s+sense|that\s+was\s+helpful|sounds\s+good)[,\.!\s-]*",
    r"^(?:okay|ok|great|awesome|understood|perfect|got it|alright)[,\.!\s]+",
    r"^(?:based\s+on\s+(?:what\s+you\s+(?:just\s+)?(?:said|shared|described)|your\s+(?:response|answer|explanation))|as\s+you\s+mentioned(?:\s+earlier)?|following\s+up\s+on\s+that|building\s+on\s+(?:that|what\s+you\s+said))[,\.!\s-]*",
    r"^(?:moving\s+(?:on|forward)(?:\s+to\s+the\s+next\s+section|\s+now)?|let['’]?s\s+(?:move\s+on|continue|transition))[,\.!\s-]*",
    r"^for\s+(?:sharing\s+(?:that|your\s+thoughts?|your\s+experience|your\s+answer)|your\s+answer|that)[,\.!\s-]*",
]

NON_ANSWER_PATTERN = (
    r"^(?:idk|i do not know|i don't know|i dont know|dont know|no idea|"
    r"i have no idea|not sure|i am not sure|i'm not sure|no clue|pass|skip|"
    r"i cannot answer|i can't answer)$"
)

STOP_WORDS = {
    "a", "an", "the", "in", "on", "of", "to", "for", "with", "at", "by",
    "how", "what", "why", "when", "where", "which", "can", "you", "explain",
    "describe", "discuss", "would", "could", "should", "tell", "me", "about",
}


def get_rating_label(score: float) -> str:
    if score >= 8.5:
        return "Excellent"
    if score >= 7.0:
        return "Interview ready"
    if score >= 5.0:
        return "Needs targeted practice"
    return "Needs fundamentals"


def calculate_next_difficulty(current_difficulty: str, score: float) -> str:
    current = str(current_difficulty or "beginner").lower().strip()
    if current not in LEVELS:
        current = "beginner"

    idx = LEVELS.index(current)
    if score >= 8.0 and idx < len(LEVELS) - 1:
        return LEVELS[idx + 1]
    if score <= 4.5 and idx > 0:
        return LEVELS[idx - 1]
    return current


def is_non_answer(text: str) -> bool:
    """Checks if candidate's response is an explicit non-answer or pass."""
    normalized = re.sub(r"[^a-z0-9']+", " ", (text or "").lower()).strip()
    if not normalized or len(normalized) < 4:
        return True
    return bool(re.match(NON_ANSWER_PATTERN, normalized))


def strip_json_fences(raw_text: str) -> str:
    return (raw_text or "").replace("```json", "").replace("```", "").strip()


def normalize_text_tokens(text: str) -> set:
    """Extract lowercase alphanumeric tokens excluding common stop words."""
    words = re.findall(r"\b[a-z0-9]+\b", (text or "").lower())
    return {w for w in words if w not in STOP_WORDS and len(w) > 2}


def _stem_simple_tokens(text: str) -> set:
    words = re.sub(r"[^a-z0-9\s]+", " ", (text or "").lower()).split()
    return {
        w[:-1] if (w.endswith("s") and len(w) > 3) else w
        for w in words
        if len(w) > 2
    }


def compute_jaccard_similarity(text1: str, text2: str, *, stem_plurals: bool = False) -> float:
    """Token set Jaccard similarity for near-exact match detection."""
    if stem_plurals:
        set1 = _stem_simple_tokens(text1)
        set2 = _stem_simple_tokens(text2)
    else:
        set1 = normalize_text_tokens(text1)
        set2 = normalize_text_tokens(text2)
    if not set1 or not set2:
        return 0.0
    intersection = len(set1.intersection(set2))
    union = len(set1.union(set2))
    return float(intersection / union) if union > 0 else 0.0


def compute_cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    """Cosine similarity between two normalized embedding vectors."""
    a = np.array(vec_a, dtype=float)
    b = np.array(vec_b, dtype=float)
    norm_a = np.linalg.norm(a)
    norm_b = np.linalg.norm(b)
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return float(np.dot(a, b) / (norm_a * norm_b))


def is_semantic_duplicate(
    candidate_question: str,
    previous_questions: List[str],
    embedding_service: EmbeddingService,
    similarity_threshold: float = 0.82,
    jaccard_threshold: float = 0.65,
) -> tuple[bool, float, str]:
    """
    Checks candidate question against all previously asked questions in the session.
    Returns (is_duplicate, max_similarity, duplicate_reason).
    """
    if not previous_questions or not candidate_question.strip():
        return False, 0.0, ""

    candidate_clean = candidate_question.strip()

    for prev in previous_questions:
        if not prev or not prev.strip():
            continue
        prev_clean = prev.strip()
        if candidate_clean.lower() == prev_clean.lower():
            return True, 1.0, f"Exact match with previous question: '{prev_clean}'"

        jaccard = compute_jaccard_similarity(candidate_clean, prev_clean)
        if jaccard >= jaccard_threshold:
            return True, jaccard, f"High token overlap ({jaccard:.2f}) with: '{prev_clean}'"

    try:
        candidate_emb = embedding_service.embed_query(candidate_clean)
        for prev in previous_questions:
            if not prev or not prev.strip():
                continue
            prev_emb = embedding_service.embed_query(prev.strip())
            sim = compute_cosine_similarity(candidate_emb, prev_emb)
            if sim >= similarity_threshold:
                return True, sim, f"Semantic similarity ({sim:.2f} >= {similarity_threshold}) with: '{prev.strip()}'"
    except Exception:
        pass

    return False, 0.0, ""


def is_semantic_duplicate_question(
    new_text: str,
    existing_texts: List[str],
    threshold: float = 0.75,
) -> bool:
    """Fast token-Jaccard duplicate detector used during section batch filtering."""
    if not new_text or not existing_texts:
        return False
    return any(
        compute_jaccard_similarity(new_text, existing, stem_plurals=True) >= threshold
        for existing in existing_texts
        if existing
    )


def clean_conversational_filler(text: str) -> str:
    """Removes conversational filler and repetitive acknowledgments from question text."""
    cleaned = (text or "").strip()
    changed = True
    iterations = 0
    while changed and iterations < 10:
        iterations += 1
        changed = False
        for pattern in FILLER_PATTERNS:
            new_cleaned = re.sub(pattern, "", cleaned, flags=re.IGNORECASE).strip()
            if new_cleaned != cleaned:
                cleaned = new_cleaned
                changed = True
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]
    return cleaned
