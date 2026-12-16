"""Sentiment analysis of candidate answers (VADER) plus a simple confidence signal.

Sentiment is reported to recruiters as context. It is NOT part of the score, so a
nervous or reserved candidate is never marked down for tone.
"""
import re

from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

_analyzer = SentimentIntensityAnalyzer()

HEDGES = [
    "i think", "maybe", "i guess", "not sure", "kind of", "sort of", "probably",
    "i don't know", "perhaps", "i believe", "might", "hopefully",
]


def analyze(text: str) -> dict:
    text = text or ""
    scores = _analyzer.polarity_scores(text)
    compound = scores["compound"]
    label = "positive" if compound >= 0.05 else "negative" if compound <= -0.05 else "neutral"
    lower = text.lower()
    words = max(len(re.findall(r"\w+", lower)), 1)
    hedge_count = sum(lower.count(h) for h in HEDGES)
    confidence = max(0.0, min(1.0, 1 - (hedge_count * 12) / words))
    return {
        "compound": round(compound, 3),
        "label": label,
        "positive": scores["pos"],
        "neutral": scores["neu"],
        "negative": scores["neg"],
        "confidence": round(confidence, 2),
        "word_count": words,
    }


def summarize(items: list[dict]) -> dict:
    if not items:
        return {"average": 0, "label": "neutral", "confidence": 0, "trend": []}
    avg = sum(i["compound"] for i in items) / len(items)
    conf = sum(i["confidence"] for i in items) / len(items)
    label = "positive" if avg >= 0.05 else "negative" if avg <= -0.05 else "neutral"
    return {
        "average": round(avg, 3),
        "label": label,
        "confidence": round(conf, 2),
        "trend": [i["compound"] for i in items],
    }
