# Game Export JSON Format (Part 9 Contract)

`GET /api/questions/export` returns a **root-level JSON array** of approved questions ready for downstream trivia game consumption.

## Schema

Each object contains exclusively these fields:

```json
[
  {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "category": "History",
    "subcategory": "Cold War",
    "difficulty": "hard",
    "question": "Canonical factual question?",
    "choices": ["Choice A", "Choice B", "Choice C", "Choice D"],
    "correctIndex": 0,
    "explanation": "Concise canonical factual explanation.",
    "tags": ["cold war", "military", "20th century"],
    "status": "verified",
    "sourceType": "Curated Verified Fact",
    "presentation": {
      "questionStyled": "Engaging player-facing question.",
      "explanationStyled": "Engaging player-facing explanation.",
      "hostLeadIn": "Short 1-sentence host lead-in.",
      "wrongAnswerQuips": [
        "Quip 1.",
        "Quip 2.",
        "Quip 3."
      ]
    }
  }
]
```

## Field Rules

- **Official Categories (exact strings only)**: `History`, `Science`, `Pop Culture`, `Art & Music`, `Sports`, `Technology`. (`Random` is never exported as a category.)
- **Difficulty**: strictly lowercase `"easy"`, `"medium"`, or `"hard"`.
- **Correct Index**: zero-based integer `0`, `1`, `2`, or `3` matching `choices`.
- **Presentation Keys**: strictly the 4 camelCase keys (`questionStyled`, `explanationStyled`, `hostLeadIn`, `wrongAnswerQuips` of length 3).
- **ID Reconciliation Helper**: `GET /api/questions/export?format=mapping` returns `{ "questions": [...], "idMapping": [...] }` to assist reconciling existing banks when importing/exporting UUIDs.
