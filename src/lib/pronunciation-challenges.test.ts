import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  PRONUNCIATION_CATEGORIES,
  PRONUNCIATION_CHALLENGES,
  getChallengesForCategory,
  type ChallengeDifficulty,
  type ContrastType,
  type ListeningReliability,
  type SoundPosition,
  type VerifiedPronunciationIpa,
} from "./pronunciation-challenges";

function verifiedIpa(
  challenge: (typeof PRONUNCIATION_CHALLENGES)[number],
): VerifiedPronunciationIpa {
  assert.equal(challenge.ipa.source, "verified_reference", challenge.id);
  return challenge.ipa as VerifiedPronunciationIpa;
}

const EXPECTED_IDS = [
  ...Array.from({ length: 5 }, (_, i) => `th-${i + 1}`),
  ...Array.from({ length: 5 }, (_, i) => `vowel-${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `r-${i + 1}`),
  ...Array.from({ length: 5 }, (_, i) => `h-${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `wv-${i + 1}`),
  ...Array.from({ length: 5 }, (_, i) => `stress-${i + 1}`),
].sort();

const EXPECTED_CATEGORIES = [
  "th_sounds",
  "vowels",
  "english_r",
  "h_sounds",
  "w_vs_v",
  "word_stress",
];

const CONTRAST_TYPES: ContrastType[] = [
  "minimal_pair",
  "stress_contrast",
  "family_contrast",
  "error_example",
];
const RELIABILITIES: ListeningReliability[] = ["reliable", "conditional", "not_suitable"];
const POSITIONS: SoundPosition[] = ["initial", "medial", "final", "suprasegmental"];
const DIFFICULTIES: ChallengeDifficulty[] = ["foundation", "intermediate", "advanced"];

const NON_WORDS = ["dis", "zis", "bruzzer", "ouse", "onest", "appy", "onor", "vood"];

const HOMOPHONE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["hour", "our"],
  ["wood", "would"],
];

function structuredWords(): string[] {
  const words: string[] = [];
  for (const challenge of PRONUNCIATION_CHALLENGES) {
    words.push(challenge.targetWord);
    if (challenge.confusablePair) words.push(challenge.confusablePair);
    for (const contrast of challenge.contrasts) {
      words.push(...contrast.words);
    }
  }
  return words;
}

describe("Pronunciation challenge catalogue", () => {
  test("keeps all 28 challenge IDs, unique and unchanged", () => {
    assert.equal(PRONUNCIATION_CHALLENGES.length, 28);
    const ids = PRONUNCIATION_CHALLENGES.map((c) => c.id);
    assert.equal(new Set(ids).size, 28);
    assert.deepEqual([...ids].sort(), EXPECTED_IDS);
  });

  test("keeps the six categories and category membership", () => {
    const categoryIds = PRONUNCIATION_CATEGORIES.map((c) => c.id);
    assert.deepEqual(categoryIds, EXPECTED_CATEGORIES);
    assert.equal(new Set(PRONUNCIATION_CATEGORIES.map((c) => c.label)).size, 6);

    for (const category of PRONUNCIATION_CATEGORIES) {
      assert.ok(category.label.trim().length > 0);
      assert.ok(category.description.trim().length > 0);
      assert.ok(category.iconName.trim().length > 0);
    }

    const seenCategories = new Set(PRONUNCIATION_CHALLENGES.map((c) => c.category));
    assert.deepEqual([...seenCategories].sort(), [...EXPECTED_CATEGORIES].sort());

    const labelsById = new Map(PRONUNCIATION_CATEGORIES.map((c) => [c.id, c.label]));
    for (const challenge of PRONUNCIATION_CHALLENGES) {
      assert.equal(challenge.categoryLabel, labelsById.get(challenge.category));
    }

    assert.equal(PRONUNCIATION_CHALLENGES.filter((c) => c.category === "th_sounds").length, 5);
    assert.equal(PRONUNCIATION_CHALLENGES.filter((c) => c.category === "vowels").length, 5);
    assert.equal(PRONUNCIATION_CHALLENGES.filter((c) => c.category === "english_r").length, 4);
    assert.equal(PRONUNCIATION_CHALLENGES.filter((c) => c.category === "h_sounds").length, 5);
    assert.equal(PRONUNCIATION_CHALLENGES.filter((c) => c.category === "w_vs_v").length, 4);
    assert.equal(PRONUNCIATION_CHALLENGES.filter((c) => c.category === "word_stress").length, 5);
  });

  test("provides complete, coherent metadata for every challenge", () => {
    for (const challenge of PRONUNCIATION_CHALLENGES) {
      const label = challenge.id;
      assert.ok(challenge.targetWord.trim().length > 0, label);
      assert.match(challenge.targetWord, /^[a-z]+$/, label);
      assert.ok(challenge.phenomenon.trim().length > 0, label);
      assert.ok(challenge.targetSound.trim().length > 0, label);
      assert.ok(challenge.pedagogicalObjective.trim().length > 0, label);
      assert.ok(challenge.tip.trim().length > 0, label);
      assert.ok(POSITIONS.includes(challenge.soundPosition), label);
      assert.ok(DIFFICULTIES.includes(challenge.difficulty), label);
      const ipa = verifiedIpa(challenge);
      assert.ok(ipa.us.includes("/"), label);
      assert.ok(ipa.uk.includes("/"), label);
      assert.ok(challenge.examplePhrases.length > 0, label);
      for (const phrase of challenge.examplePhrases) {
        assert.ok(phrase.trim().length > 2, label);
      }
      assert.ok(
        challenge.examplePhrases.some((phrase) =>
          phrase.toLowerCase().includes(challenge.targetWord.toLowerCase()),
        ),
        `${label}: at least one example phrase should contain the target word`,
      );

      assert.ok(challenge.limits.tts.trim().length > 0, label);
      assert.ok(challenge.limits.speechRecognition.trim().length > 0, label);
      assert.ok(challenge.contrasts.length > 0, label);
    }
  });

  test("classifies every contrast and enforces consistency rules", () => {
    for (const challenge of PRONUNCIATION_CHALLENGES) {
      for (const [index, contrast] of challenge.contrasts.entries()) {
        const label = `${challenge.id} contrast ${index}`;
        assert.ok(CONTRAST_TYPES.includes(contrast.type), label);
        assert.ok(RELIABILITIES.includes(contrast.listeningReliability), label);
        assert.ok(contrast.note.trim().length > 0, label);
        assert.ok(contrast.words.length > 0, label);

        for (const word of contrast.words) {
          assert.match(word, /^[a-z]+$/, `${label}: unexpected word form "${word}"`);
        }

        if (contrast.type === "minimal_pair" || contrast.type === "family_contrast") {
          assert.equal(contrast.words.length, 2, label);
          assert.notEqual(contrast.words[0], contrast.words[1], label);
        }

        if (contrast.type === "error_example") {
          assert.equal(contrast.words.length, 1, label);
          assert.equal(contrast.listeningReliability, "not_suitable", label);
        }

        if (contrast.type === "stress_contrast" || contrast.type === "family_contrast") {
          assert.notEqual(contrast.listeningReliability, "reliable", label);
        }
      }
    }
  });

  test("never presents a non-word or a stress-marked spelling as an English word", () => {
    const words = structuredWords();
    for (const nonWord of NON_WORDS) {
      assert.ok(!words.includes(nonWord), `unexpected structured word: ${nonWord}`);
    }

    for (const word of words) {
      assert.match(word, /^[a-z]+$/, `structured word must be lowercase letters: ${word}`);
      assert.ok(!/[A-Z]/.test(word), `uppercase stress spelling leaked into data: ${word}`);
    }

    for (const challenge of PRONUNCIATION_CHALLENGES) {
      for (const contrast of challenge.contrasts) {
        if (contrast.type === "error_example") {
          assert.deepEqual(contrast.words, [challenge.targetWord]);
        }
      }
    }
  });

  test("never uses homophones as a listening-discrimination contrast", () => {
    for (const challenge of PRONUNCIATION_CHALLENGES) {
      for (const contrast of challenge.contrasts) {
        const pair = new Set(contrast.words);
        for (const [a, b] of HOMOPHONE_PAIRS) {
          if (pair.has(a) && pair.has(b)) {
            assert.fail(`${challenge.id} uses homophones ${a}/${b} as a contrast`);
          }
        }
        assert.equal(
          contrast.listeningReliability === "reliable" &&
            contrast.words.includes("hour") &&
            contrast.words.includes("our"),
          false,
        );
      }
    }
  });

  test("documents TTS and speech-recognition limits for ambiguous and stress cases", () => {
    const ambiguousOrStressIds = [
      "th-2",
      "th-5",
      "vowel-3",
      "r-3",
      "h-1",
      "h-2",
      "h-3",
      "h-4",
      "h-5",
      "wv-4",
      "stress-1",
      "stress-2",
      "stress-3",
      "stress-4",
      "stress-5",
    ];
    const ipaNoteIds = new Set([
      "th-2",
      "th-5",
      "vowel-3",
      "r-3",
      "h-1",
      "h-2",
      "wv-4",
      "stress-1",
      "stress-2",
      "stress-3",
      "stress-4",
      "stress-5",
    ]);
    for (const id of ambiguousOrStressIds) {
      const challenge = PRONUNCIATION_CHALLENGES.find((c) => c.id === id);
      assert.ok(challenge, id);
      if (ipaNoteIds.has(id)) {
        assert.ok(challenge.ipa.note && challenge.ipa.note.trim().length > 0, `${id} IPA note`);
      }
      assert.ok(challenge.limits.tts.trim().length > 0, `${id} TTS limit`);
      assert.ok(challenge.limits.speechRecognition.trim().length > 0, `${id} ASR limit`);
    }

    for (const challenge of PRONUNCIATION_CHALLENGES.filter((c) => c.category === "word_stress")) {
      assert.ok(challenge.stressNote && challenge.stressNote.trim().length > 0, challenge.id);
      assert.equal(challenge.soundPosition, "suprasegmental", challenge.id);
      assert.match(challenge.limits.speechRecognition, /stress/i, challenge.id);
      for (const contrast of challenge.contrasts) {
        assert.ok(
          contrast.type === "stress_contrast" || contrast.type === "family_contrast",
          challenge.id,
        );
        assert.notEqual(contrast.listeningReliability, "reliable", challenge.id);
      }
    }
  });

  test("documents US and UK IPA variants and homograph/homophone notes", () => {
    const rock = PRONUNCIATION_CHALLENGES.find((c) => c.id === "r-4");
    const rockIpa = rock ? verifiedIpa(rock) : null;
    assert.equal(rockIpa?.us, "/rɑk/");
    assert.equal(rockIpa?.uk, "/rɒk/");

    const thought = PRONUNCIATION_CHALLENGES.find((c) => c.id === "th-4");
    const thoughtIpa = thought ? verifiedIpa(thought) : null;
    assert.equal(thoughtIpa?.us, "/θɔt/");
    assert.equal(thoughtIpa?.uk, "/θɔːt/");

    const live = PRONUNCIATION_CHALLENGES.find((c) => c.id === "vowel-3");
    assert.match(live?.ipa.note ?? "", /\/laɪv\//);

    const read = PRONUNCIATION_CHALLENGES.find((c) => c.id === "r-3");
    assert.match(read?.ipa.note ?? "", /\/rɛd\//);
    assert.match(read?.ipa.note ?? "", /\/lɛd\//);

    const hour = PRONUNCIATION_CHALLENGES.find((c) => c.id === "h-1");
    assert.ok(hour?.contrasts.some((c) => /homophone/i.test(c.note)));
    assert.equal(hour?.confusablePair, undefined);

    const house = PRONUNCIATION_CHALLENGES.find((c) => c.id === "h-2");
    assert.match(house?.ipa.note ?? "", /\/haʊz\//);

    for (const challenge of PRONUNCIATION_CHALLENGES) {
      const ipa = verifiedIpa(challenge);
      assert.ok(ipa.us.startsWith("/"), challenge.id);
      assert.ok(ipa.uk.startsWith("/"), challenge.id);
    }
  });

  test("keeps legacy confusablePair only for real-word minimal-pair partners", () => {
    for (const challenge of PRONUNCIATION_CHALLENGES) {
      if (!challenge.confusablePair) continue;
      const pair = challenge.contrasts.find(
        (c) =>
          c.type === "minimal_pair" &&
          c.words.includes(challenge.targetWord) &&
          c.words.includes(challenge.confusablePair as string),
      );
      assert.ok(pair, `${challenge.id} confusablePair must match a target minimal pair`);
    }

    const stressWithoutLegacyPair = PRONUNCIATION_CHALLENGES.filter(
      (c) => c.category === "word_stress",
    );
    for (const challenge of stressWithoutLegacyPair) {
      assert.equal(challenge.confusablePair, undefined, challenge.id);
    }
  });

  test("getChallengesForCategory filters correctly and preserves the mixed mode", () => {
    for (const category of EXPECTED_CATEGORIES) {
      const all = PRONUNCIATION_CHALLENGES.filter((c) => c.category === category);
      const selected = getChallengesForCategory(category, 3);
      assert.equal(selected.length, Math.min(3, all.length));
      for (const challenge of selected) {
        assert.equal(challenge.category, category);
      }
    }

    const mixed = getChallengesForCategory("mixed", 28);
    assert.equal(mixed.length, 28);
    assert.equal(new Set(mixed.map((c) => c.id)).size, 28);
    assert.equal(mixed[0].id.startsWith("custom-"), false);
  });
});
