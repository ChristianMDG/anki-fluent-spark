# Pronunciation ↔ Library data contract

> Decision date: 2026-12-23 (Mission 08.1)

## 1. Flow

1. User enters a word/phrase in `/pronunciation`.
2. `analyzePronunciationChallenge` checks `custom_pronunciation_items` by
   normalized equality key (`normalizePronunciationKey`: NFKC, collapsed
   whitespace, lowercase), then calls Gemini if needed, validates with Zod and
   stores the structured analysis in `custom_pronunciation_items.analysis`.
3. When the user adds the word to Library, the Pronunciation screen calls
   `generateVocabCard` with `sourceType: "pronunciation"`,
   `sourceRef: word`, `sourceContext: "AI-assisted pronunciation practice"`.
4. `generateVocabCard` looks up the existing cached pronunciation analysis
   through a small provider abstraction (`src/lib/pronunciation-library.ts`).
   - If an analysis exists, the card prompt includes it as context and the
     card's `ipa` column is filled from `analysis.ipaSuggestion` only (or
     `NULL` when the AI suggested no transcription). The IPA returned by the
     card-language model is ignored, so no second independent transcription is
     accepted.
   - If no analysis exists or the cache lookup fails, card generation falls
     back to the existing card-AI IPA flow; the failure is logged without
     exposing internals and never blocks card creation.
5. The Library card keeps the usual `cards` columns and provenance
   (`source_type='pronunciation'`, `source_ref`, `source_context`). The rich
   analysis is **not** duplicated into new card columns; it remains in the
   pronunciation cache JSONB.

## 2. Canonical data contract (stored analysis JSONB)

`custom_pronunciation_items.analysis` stores a self-describing payload:

| Field | Meaning | Source of truth |
| --- | --- | --- |
| `source` | Always `"ai_suggestion"`; never `"verified_reference"` | Assigned by the app / serializer, validated on read |
| `generatedAt` | ISO timestamp of the analysis generation | Assigned by the app at serialization (cache `created_at` remains the row creation date) |
| `analyzedWord` | English word/expression analysed | Validated against the requested word |
| `challengeCategory` | Primary challenge category enum | Zod enum |
| `ipaSuggestion` | Single AI transcription suggestion or `null` | AI output, optional |
| `accent` | Suggested accent only if identifiable, or `null` | AI output, optional |
| `syllables` | Syllable breakdown when confidently available, else `[]` | AI output, optional array |
| `stressSuggestion` | Suggested stress/rhythm note or `null` | AI output, optional |
| `articulationExplanation` | Simple articulation guidance for French speakers | Required AI text |
| `placement` | `{ tongue, lips, jaw }` nullable guidance | AI output, optional |
| `frenchSpeakerDifficulties` | Likely difficulties for French speakers | AI output, 1–4 items |
| `confusableAlternative` / `contrastNote` | Real-word contrast and explanation | Optional |
| `practiceSentence` | Short natural practice sentence | Optional |
| `ambiguityNote` / `uncertaintyNote` | Homograph/context assumption and uncertainty | Optional |

The legacy flat columns (`ipa`, `challenge_category`, `articulation_tip`,
`confusable_alternative`, `stress_note`) remain populated for backward
compatibility and for mapping pre-Mission-08 rows as explicitly unverified AI
suggestions (`uncertaintyNote` explains that structured details were not
stored).

## 3. Provenance rules

- `PronunciationAnalysis.source` is always `"ai_suggestion"`. A stored JSON
  payload claiming any other source is rejected by validation and falls back to
  legacy AI mapping; `verified_reference` is only used by the built-in curated
  catalogue (`PronunciationIpa` discriminated union).
- A card created from Pronunciation carries `source_type='pronunciation'` and
  Library displays its IPA with an “AI IPA suggestion — not a verified
  reference” label. Existing cards without that provenance are left untouched.
- No migration or backfill rewrites existing `cards` rows or existing cache
  rows. Old Library cards keep displaying their stored content.

## 4. Test coverage (implementation)

- `src/lib/pronunciation-analysis.test.ts`: AI response validation, missing
  optional fields, homographs/uncertainty, stored-source tamper rejection,
  legacy cache mapping.
- `src/lib/pronunciation-cache.test.ts`: normalization/literal `%`/`_`,
  exact lookup fallback, insert/update/`23505` conflict strategy, serialized
  payload includes `source` and `generatedAt`.
- `src/lib/pronunciation-library.test.ts`: reuse vs fallback, provider/cache
  error handling, single-IPA resolution, prompt context and provenance label.
- `src/lib/migrations.test.ts`: journal/file/index coherence, Mission 08 mirror,
  snapshot chain, documented unique-index divergence.
