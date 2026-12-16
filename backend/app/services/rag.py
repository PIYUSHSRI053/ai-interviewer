"""Retrieval over resume chunks (RAG).

Uses a TF-IDF vector index with cosine similarity: fast, runs offline, and needs no
embedding API. Swap `ResumeIndex` for a dense-embedding store (e.g. MongoDB Atlas
Vector Search) later without changing callers.
"""
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

# Queries used to build a structured picture of the resume before the interview.
PROFILE_QUERIES = {
    "experience": "work experience job title company responsibilities years",
    "skills": "skills technologies tools programming languages frameworks",
    "projects": "projects built developed designed implemented results impact",
    "education": "education degree university college certification",
    "achievements": "achievements awards improved increased reduced led",
}


class ResumeIndex:
    def __init__(self, chunks: list[str]):
        self.chunks = chunks or [""]
        self.vectorizer = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), sublinear_tf=True)
        self.matrix = self.vectorizer.fit_transform(self.chunks)

    def search(self, query: str, k: int = 3) -> list[dict]:
        if not query.strip():
            return []
        q = self.vectorizer.transform([query])
        scores = cosine_similarity(q, self.matrix)[0]
        ranked = scores.argsort()[::-1][:k]
        return [
            {"chunk": self.chunks[i], "score": round(float(scores[i]), 3), "index": int(i)}
            for i in ranked
            if scores[i] > 0
        ]

    def context(self, query: str, k: int = 3) -> str:
        hits = self.search(query, k)
        return "\n---\n".join(h["chunk"] for h in hits) if hits else ""

    def profile_context(self) -> dict[str, str]:
        return {name: self.context(q, k=2) for name, q in PROFILE_QUERIES.items()}
