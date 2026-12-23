import type { PronunciationAnalysis } from "./pronunciation-analysis";

export type ContrastType = "minimal_pair" | "stress_contrast" | "family_contrast" | "error_example";

/**
 * How suitable a contrast is for a future listening-discrimination exercise.
 *
 * - reliable: real-word contrast that encodes the difference without ambiguity.
 * - conditional: usable only with explicit phrase context or a controlled voice.
 * - not_suitable: teaching/error example only; never use it for discrimination.
 */
export type ListeningReliability = "reliable" | "conditional" | "not_suitable";

export type SoundPosition = "initial" | "medial" | "final" | "suprasegmental";

export type ChallengeDifficulty = "foundation" | "intermediate" | "advanced";

/**
 * Phonetic transcriptions are either curated US/UK references from the built-in
 * catalogue or an explicitly unverified AI suggestion. AI output must never be
 * stored or rendered as two accent-specific references.
 */
export interface VerifiedPronunciationIpa {
  source: "verified_reference";
  us: string;
  uk: string;
  note?: string;
}

export interface AiSuggestedPronunciationIpa {
  source: "ai_suggestion";
  suggestion: string | null;
  accent: string | null;
  note?: string;
}

export type PronunciationIpa = VerifiedPronunciationIpa | AiSuggestedPronunciationIpa;

export function isVerifiedPronunciationIpa(ipa: PronunciationIpa): ipa is VerifiedPronunciationIpa {
  return ipa.source === "verified_reference";
}

export function isAiSuggestedPronunciationIpa(
  ipa: PronunciationIpa,
): ipa is AiSuggestedPronunciationIpa {
  return ipa.source === "ai_suggestion";
}

export function createAiSuggestedIpa(analysis: PronunciationAnalysis): AiSuggestedPronunciationIpa {
  return {
    source: "ai_suggestion",
    suggestion: analysis.ipaSuggestion,
    accent: analysis.accent,
    note: "AI-generated phonetic suggestion; not a verified phonetic reference.",
  };
}

export interface PronunciationContrast {
  type: ContrastType;
  /**
   * Real English words in the contrast. Minimal pairs and family contrasts
   * contain two words; a single-word entry is an error example, not a pair.
   */
  words: readonly string[];
  /** Explains the contrast, its limits and any context needed. */
  note: string;
  listeningReliability: ListeningReliability;
}

export interface PronunciationTechnologyLimits {
  /** Limits of browser speech synthesis as a reference voice. */
  tts: string;
  /** Limits of browser speech recognition as a lexical transcript. */
  speechRecognition: string;
}

export interface CategoryInfo {
  id: string;
  label: string;
  description: string;
  iconName: string;
}

/** Fields shared by built-in challenges and AI-generated custom words. */
export interface PronunciationChallengeBase {
  id: string;
  category: string;
  categoryLabel: string;
  targetWord: string;
  ipa: PronunciationIpa;
  /** Legacy single-word confusable used by the current session UI. */
  confusablePair?: string;
  tip: string;
  /** Optional stress / rhythm note for multisyllabic or stress-focused items. */
  stressNote?: string;
  /** Structured AI analysis for custom words; absent on built-in catalogue items. */
  analysis?: PronunciationAnalysis;
}

/**
 * Enriched built-in challenge content. New fields describe what is taught and
 * how reliably it can be practised with browser TTS and speech recognition;
 * they do not implement exercises or a phonological scoring system.
 */
export interface PronunciationChallenge extends PronunciationChallengeBase {
  /** Primary phonetic phenomenon targeted by the challenge. */
  phenomenon: string;
  /** Target sound or suprasegmental feature, e.g. "/θ/" or "word stress". */
  targetSound: string;
  soundPosition: SoundPosition;
  difficulty: ChallengeDifficulty;
  /** Observable learning goal for the learner. */
  pedagogicalObjective: string;
  /** Structured contrasts; the first entry is the primary contrast. */
  contrasts: readonly PronunciationContrast[];
  /** Short real English phrases that provide context. */
  examplePhrases: readonly string[];
  /** Explicit limits of browser TTS and speech recognition for this item. */
  limits: PronunciationTechnologyLimits;
}

export const PRONUNCIATION_CATEGORIES: CategoryInfo[] = [
  {
    id: "th_sounds",
    label: "TH Sounds (θ / ð)",
    description:
      "Master unvoiced θ ('think') and voiced ð ('this') without slipping into S/Z or T/D.",
    iconName: "Volume2",
  },
  {
    id: "vowels",
    label: "Long vs Short Vowels",
    description:
      "Distinguish tense vs relaxed vowel pairs like 'ship' vs 'sheep' or 'full' vs 'fool'.",
    iconName: "Music",
  },
  {
    id: "english_r",
    label: "English R vs L",
    description:
      "Curl tongue back without touching the upper palate to avoid French guttural R or L.",
    iconName: "Mic",
  },
  {
    id: "h_sounds",
    label: "Silent & Aspirated H",
    description: "Know when to exhale H softly ('house') and when H is completely silent ('hour').",
    iconName: "Wind",
  },
  {
    id: "w_vs_v",
    label: "W vs V Distinction",
    description:
      "Round lips into an 'O' for W ('west') vs touching upper teeth to lower lip for V ('vest').",
    iconName: "Smile",
  },
  {
    id: "word_stress",
    label: "Word Stress Placement",
    description: "Learn syllable emphasis shifts (e.g., noun 'REcord' vs verb 'reCORD').",
    iconName: "Activity",
  },
];

const DEFAULT_TTS_LIMIT =
  "Browser speechSynthesis uses the device's en-US voice; voice, accent and audio quality vary and are not a controlled reference recording.";
const DEFAULT_ASR_LIMIT =
  "Browser speech recognition only returns a lexical transcript; it is not a phonetic score and may misrecognize close sounds.";

const STRESS_ASR_LIMIT =
  "Speech recognition transcribes words, not syllable prominence; a matching transcript cannot prove which syllable was stressed.";

export const PRONUNCIATION_CHALLENGES: PronunciationChallenge[] = [
  // 1. TH Sounds
  {
    id: "th-1",
    category: "th_sounds",
    categoryLabel: "TH Sounds (θ / ð)",
    targetWord: "think",
    ipa: { source: "verified_reference", us: "/θɪŋk/", uk: "/θɪŋk/" },
    confusablePair: "sink",
    phenomenon: "Voiceless dental fricative /θ/ versus alveolar fricative /s/",
    targetSound: "/θ/ (voiceless dental fricative)",
    soundPosition: "initial",
    difficulty: "foundation",
    pedagogicalObjective:
      "Produce /θ/ with the tongue tip between the teeth in 'think' and distinguish it from /s/ in 'sink'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["think", "sink"],
        note: "Real English minimal pair contrasting /θ/ with /s/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Place your tongue tip gently between your upper and lower teeth and blow air out softly. Don't press tongue against your upper teeth like 'S'.",
    examplePhrases: ["I think it is fine.", "What do you think?"],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "The recognizer may transcribe 'think' as 'sink' or another word; the transcript is a lexical proxy, not a dental-fricative score.",
    },
  },
  {
    id: "th-2",
    category: "th_sounds",
    categoryLabel: "TH Sounds (θ / ð)",
    targetWord: "this",
    ipa: {
      source: "verified_reference",
      us: "/ðɪs/",
      uk: "/ðɪs/",
      note: "No standard minimal pair uses 'this'; common French-speaker substitutions /d/ and /z/ are documented in the contrasts.",
    },
    phenomenon: "Voiced dental fricative /ð/ versus /d/ or /z/ substitution",
    targetSound: "/ð/ (voiced dental fricative)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Produce voiced /ð/ with the tongue tip between the teeth in 'this' instead of substituting /d/ or /z/.",
    contrasts: [
      {
        type: "error_example",
        words: ["this"],
        note: "No standard English minimal pair uses 'this' itself. French speakers often substitute /d/ or /z/; spellings like 'dis' or 'zis' are error approximations, not English words.",
        listeningReliability: "not_suitable",
      },
      {
        type: "minimal_pair",
        words: ["then", "den"],
        note: "Related real-word pair contrasting /ð/ and /d/ in initial position; it trains the same contrast but is not the target word 'this'.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Keep your tongue tip between your teeth while vibrating your vocal cords. Avoid tapping like a 'D'.",
    examplePhrases: ["This is my book.", "Is this yours?"],
    limits: {
      tts: "Browser TTS can read 'this', but an isolated 'dis' or 'zis' is not a standard English word and must not be used as a model or discrimination partner.",
      speechRecognition:
        "Recognition may normalize a dental error to 'this' or transcribe a substituted /d/ differently; a transcript cannot certify /ð/ articulation.",
    },
  },
  {
    id: "th-3",
    category: "th_sounds",
    categoryLabel: "TH Sounds (θ / ð)",
    targetWord: "three",
    ipa: { source: "verified_reference", us: "/θriː/", uk: "/θriː/" },
    confusablePair: "tree",
    phenomenon: "Voiceless dental fricative /θ/ followed by /r/",
    targetSound: "/θ/ in the /θr/ cluster",
    soundPosition: "initial",
    difficulty: "advanced",
    pedagogicalObjective:
      "Start 'three' with tongue-between-teeth /θ/ followed by /r/, and distinguish it from 'tree'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["three", "tree"],
        note: "Real English minimal pair contrasting /θr/ with /tr/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Start with tongue between teeth for 'TH', then pull back for 'R'. Don't touch the roof of your mouth with your tongue tip.",
    examplePhrases: ["Three tickets, please.", "I have three brothers."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "Recognition may confuse 'three' with 'tree' or 'free'; the transcript is a lexical proxy, not a /θr/ cluster score.",
    },
  },
  {
    id: "th-4",
    category: "th_sounds",
    categoryLabel: "TH Sounds (θ / ð)",
    targetWord: "thought",
    ipa: {
      source: "verified_reference",
      us: "/θɔt/",
      uk: "/θɔːt/",
      note: "US /θɔt/ is also realized /θɑt/ in cot–caught merged varieties; UK has the long vowel /ɔː/.",
    },
    confusablePair: "taught",
    phenomenon: "Voiceless dental fricative /θ/ versus alveolar stop /t/",
    targetSound: "/θ/ (voiceless dental fricative)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Pass continuous air over the tongue tip between the teeth in 'thought' and distinguish it from 'taught'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["thought", "taught"],
        note: "Real English minimal pair contrasting /θ/ with /t/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Pass continuous air over the tongue tip between teeth. Don't stop the air flow abruptly like a 'T'.",
    examplePhrases: ["I thought about it.", "That was a good thought."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "Recognition may transcribe 'thought' as 'taught' or another word; the transcript does not measure frication or dental placement.",
    },
  },
  {
    id: "th-5",
    category: "th_sounds",
    categoryLabel: "TH Sounds (θ / ð)",
    targetWord: "brother",
    ipa: {
      source: "verified_reference",
      us: "/ˈbrʌð.ɚ/",
      uk: "/ˈbrʌð.ə/",
      note: "No standard minimal pair uses 'brother'; the medial /ð/ substitution /z/ is documented in the contrasts.",
    },
    phenomenon: "Voiced dental fricative /ð/ in medial position versus /z/ substitution",
    targetSound: "/ð/ (voiced dental fricative)",
    soundPosition: "medial",
    difficulty: "advanced",
    pedagogicalObjective:
      "Keep the tongue tip between the teeth for medial /ð/ in 'brother' instead of substituting /z/ or /d/.",
    contrasts: [
      {
        type: "error_example",
        words: ["brother"],
        note: "French speakers may realize medial /ð/ as /z/; 'bruzzer' is not a standard English word and is only an error approximation.",
        listeningReliability: "not_suitable",
      },
      {
        type: "minimal_pair",
        words: ["breathe", "breeze"],
        note: "Related real-word pair contrasting /ð/ with /z/ in final position; it trains the same voiced-fricative contrast, not the target word 'brother'.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Voiced TH in the middle — keep tongue tip between teeth, don't let it slip back into a French 'Z'.",
    stressNote: "Stress the first syllable: BRO-ther (/ˈbrʌð.ɚ/ US, /ˈbrʌð.ə/ UK).",
    examplePhrases: ["My brother is older.", "This is my brother."],
    limits: {
      tts: "Browser TTS can read 'brother', but 'bruzzer' is not a standard English word and must not be used as a model or discrimination partner. Voice quality varies.",
      speechRecognition:
        "A substituted /z/ may still be transcribed as 'brother'; a lexical transcript cannot detect the medial dental articulation.",
    },
  },

  // 2. Long vs Short Vowels
  {
    id: "vowel-1",
    category: "vowels",
    categoryLabel: "Long vs Short Vowels",
    targetWord: "ship",
    ipa: { source: "verified_reference", us: "/ʃɪp/", uk: "/ʃɪp/" },
    confusablePair: "sheep",
    phenomenon: "Short lax /ɪ/ versus long tense /iː/",
    targetSound: "/ɪ/ (short lax front vowel)",
    soundPosition: "medial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Pronounce the relaxed /ɪ/ in 'ship' and distinguish it from the tense /iː/ in 'sheep'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["ship", "sheep"],
        note: "Real English minimal pair contrasting /ɪ/ with /iː/.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Relax your jaw and tongue for short 'I' (/ɪ/). Don't smile wide or stretch your lips like long 'EE'.",
    examplePhrases: ["The ship left the port.", "The sheep left on the ship."],
    limits: {
      tts: "Some browser voices make the length difference between /ɪ/ and /iː/ subtle; rate and voice vary.",
      speechRecognition:
        "Speech recognition often maps /ɪ/ and /iː/ to the same lexical guess; the transcript is not a vowel-length score.",
    },
  },
  {
    id: "vowel-2",
    category: "vowels",
    categoryLabel: "Long vs Short Vowels",
    targetWord: "full",
    ipa: { source: "verified_reference", us: "/fʊl/", uk: "/fʊl/" },
    confusablePair: "fool",
    phenomenon: "Short lax /ʊ/ versus long tense /uː/",
    targetSound: "/ʊ/ (short lax rounded vowel)",
    soundPosition: "medial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Keep /ʊ/ in 'full' short and relaxed, and distinguish it from the tense /uː/ in 'fool'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["full", "fool"],
        note: "Real English minimal pair contrasting /ʊ/ with /uː/.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Short 'UH' (/ʊ/) as in 'foot' — keep lips slightly rounded and relaxed, not tightly pouted like 'fool'.",
    examplePhrases: ["I am full.", "The cup is full."],
    limits: {
      tts: "Browser TTS may not make /ʊ/ versus /uː/ length strongly distinct at every rate or voice.",
      speechRecognition:
        "Recognition may accept or confuse 'full' and 'fool'; the transcript does not measure vowel quality or duration.",
    },
  },
  {
    id: "vowel-3",
    category: "vowels",
    categoryLabel: "Long vs Short Vowels",
    targetWord: "live",
    ipa: {
      source: "verified_reference",
      us: "/lɪv/",
      uk: "/lɪv/",
      note: "Heteronym: the verb 'live' is /lɪv/, while the adjective/adverb 'live' (e.g. live music) is /laɪv/. Use phrase context to force the verb reading.",
    },
    confusablePair: "leave",
    phenomenon: "Short lax /ɪ/ versus long tense /iː/ in a heterograph",
    targetSound: "/ɪ/ (short lax front vowel)",
    soundPosition: "medial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "In verb context, pronounce 'live' with /ɪ/ and distinguish it from 'leave' with /iː/.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["live", "leave"],
        note: "Real English minimal pair in verb context, but isolated 'live' can also be read /laɪv/; phrase context is required.",
        listeningReliability: "conditional",
      },
    ],
    tip: "Keep your tongue low and relaxed for short 'I'. 'Leave' has a tense, higher 'EE' sound.",
    examplePhrases: ["I live in Paris.", "They live near the park."],
    limits: {
      tts: "Without context, browser TTS may pronounce 'live' as /laɪv/ (adjective); use a full phrase such as 'I live here' to model the verb.",
      speechRecognition:
        "Recognition may choose a homograph reading or confuse 'live' with 'leave'; the transcript is not a vowel-quality score.",
    },
  },
  {
    id: "vowel-4",
    category: "vowels",
    categoryLabel: "Long vs Short Vowels",
    targetWord: "hit",
    ipa: { source: "verified_reference", us: "/hɪt/", uk: "/hɪt/" },
    confusablePair: "heat",
    phenomenon: "Short lax /ɪ/ versus long tense /iː/",
    targetSound: "/ɪ/ (short lax front vowel)",
    soundPosition: "medial",
    difficulty: "foundation",
    pedagogicalObjective:
      "Use a quick, relaxed /ɪ/ in 'hit' and distinguish it from the tense /iː/ in 'heat'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["hit", "heat"],
        note: "Real English minimal pair contrasting /ɪ/ with /iː/.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Short 'I' is quick and relaxed in the center of your mouth; 'heat' is tense with lips pulled back.",
    examplePhrases: ["Hit the ball.", "The heat is strong."],
    limits: {
      tts: "The /ɪ/-/iː/ contrast may be subtle depending on the browser voice and speaking rate.",
      speechRecognition:
        "The recognizer may map both vowels to 'hit' or 'heat'; a matching transcript is not proof of vowel duration.",
    },
  },
  {
    id: "vowel-5",
    category: "vowels",
    categoryLabel: "Long vs Short Vowels",
    targetWord: "pull",
    ipa: { source: "verified_reference", us: "/pʊl/", uk: "/pʊl/" },
    confusablePair: "pool",
    phenomenon: "Short lax /ʊ/ versus long tense /uː/",
    targetSound: "/ʊ/ (short lax rounded vowel)",
    soundPosition: "medial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Use a shorter, more relaxed /ʊ/ in 'pull' and distinguish it from the tense /uː/ in 'pool'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["pull", "pool"],
        note: "Real English minimal pair contrasting /ʊ/ with /uː/.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Short 'UH' (/ʊ/) is shorter and more relaxed than the tense 'OO' (/uː/) in 'pool'.",
    examplePhrases: ["Pull the door.", "The pool is cold."],
    limits: {
      tts: "Browser TTS may not make the /ʊ/-/uː/ length contrast strongly audible depending on voice and rate.",
      speechRecognition:
        "Recognition may confuse 'pull' and 'pool'; the transcript does not score vowel length or rounding.",
    },
  },

  // 3. English R
  {
    id: "r-1",
    category: "english_r",
    categoryLabel: "English R vs L",
    targetWord: "right",
    ipa: { source: "verified_reference", us: "/raɪt/", uk: "/raɪt/" },
    confusablePair: "light",
    phenomenon: "English approximant /r/ versus lateral /l/",
    targetSound: "/r/ (English approximant, not a uvular French R)",
    soundPosition: "initial",
    difficulty: "foundation",
    pedagogicalObjective:
      "Produce an English /r/ with the tongue tip suspended in 'right' and distinguish it from /l/ in 'light'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["right", "light"],
        note: "Real English minimal pair contrasting /r/ with /l/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Curl your tongue back without touching the roof of your mouth. For 'L', the tongue tip touches behind upper teeth.",
    examplePhrases: ["Turn right here.", "That is the right answer."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "The recognizer may confuse 'right' with 'light' or 'write'; the transcript is a lexical proxy, not an /r/ articulation score.",
    },
  },
  {
    id: "r-2",
    category: "english_r",
    categoryLabel: "English R vs L",
    targetWord: "rice",
    ipa: { source: "verified_reference", us: "/raɪs/", uk: "/raɪs/" },
    confusablePair: "lice",
    phenomenon: "English approximant /r/ versus lateral /l/",
    targetSound: "/r/ (English approximant)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Keep the tongue tip away from the upper gum ridge for /r/ in 'rice' and distinguish it from /l/ in 'lice'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["rice", "lice"],
        note: "Real English minimal pair contrasting /r/ with /l/. 'lice' is a standard but less frequent word, so phrase context helps.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Pull your tongue back into the middle of your mouth. Do NOT touch your front teeth or upper gum.",
    examplePhrases: ["I eat rice every day.", "We bought rice at the market."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "Recognition may prefer a more frequent word than 'lice' or confuse 'rice' with 'rise'; the transcript is not an articulation score.",
    },
  },
  {
    id: "r-3",
    category: "english_r",
    categoryLabel: "English R vs L",
    targetWord: "read",
    ipa: {
      source: "verified_reference",
      us: "/riːd/",
      uk: "/riːd/",
      note: "Heteronym: present 'read' is /riːd/ and past 'read' is /rɛd/. The partner 'lead' is also a heteronym (/liːd/ guide, /lɛd/ metal). Phrase context is required.",
    },
    confusablePair: "lead",
    phenomenon: "English approximant /r/ versus lateral /l/ in heterographs",
    targetSound: "/r/ (English approximant)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "In clear present-tense context, produce /r/ in 'read' and distinguish it from /l/ in 'lead'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["read", "lead"],
        note: "Real English minimal pair only in selected phrase contexts: 'I read every day' (/riːd/) versus 'Please lead the way' (/liːd/). Isolated readings are ambiguous because both spellings are heterographs.",
        listeningReliability: "conditional",
      },
    ],
    tip: "Round your lips slightly and pull tongue back. Avoid resting your tongue against the upper gum ridge.",
    examplePhrases: ["I read every day.", "Please lead the way."],
    limits: {
      tts: "Isolated 'read' and 'lead' each have two pronunciations; browser TTS may choose the wrong reading without sentence context.",
      speechRecognition:
        "Recognition may select either heterograph reading and cannot verify initial /r/ versus /l/ from the transcript alone.",
    },
  },
  {
    id: "r-4",
    category: "english_r",
    categoryLabel: "English R vs L",
    targetWord: "rock",
    ipa: { source: "verified_reference", us: "/rɑk/", uk: "/rɒk/" },
    confusablePair: "lock",
    phenomenon: "English approximant /r/ versus lateral /l/; US/UK vowel difference",
    targetSound: "/r/ (English approximant)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Produce /r/ with the tongue tip suspended in 'rock' and distinguish it from /l/ in 'lock'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["rock", "lock"],
        note: "Real English minimal pair contrasting /r/ with /l/. The vowel is documented separately as US /ɑ/ and UK /ɒ/.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Keep the tongue tip suspended mid-mouth for 'R'. Don't flick your tongue against upper front teeth.",
    examplePhrases: ["The rock is heavy.", "Do not rock the boat."],
    limits: {
      tts: "Browser TTS uses an en-US voice; the US vowel /ɑ/ differs from the documented UK /ɒ/ even though the /r/-/l/ contrast is the target.",
      speechRecognition:
        "Recognition may confuse 'rock' with 'lock' or 'rock' with 'wok' depending on accent; the transcript is not a phonetic score.",
    },
  },

  // 4. Silent / Aspirated H
  {
    id: "h-1",
    category: "h_sounds",
    categoryLabel: "Silent & Aspirated H",
    targetWord: "hour",
    ipa: {
      source: "verified_reference",
      us: "/ˈaʊ.ɚ/",
      uk: "/ˈaʊ.ə/",
      note: "Homophone: 'hour' and 'our' share the same pronunciation; there is no /h/ onset.",
    },
    phenomenon: "Silent letter h: vowel-initial pronunciation with no /h/ onset",
    targetSound: "silent h (no /h/ onset)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Start 'hour' directly with the vowel /aʊ/ and avoid inserting an /h/ sound.",
    contrasts: [
      {
        type: "error_example",
        words: ["hour"],
        note: "'hour' and 'our' are homophones (/ˈaʊ.ɚ/ US, /ˈaʊ.ə/ UK); they must not be used as a listening-discrimination pair. This entry teaches omission of /h/.",
        listeningReliability: "not_suitable",
      },
    ],
    tip: "The 'H' in 'hour' is SILENT. Start directly with the vowel sound 'OW'.",
    stressNote: "Stress the first syllable: HOUR (/ˈaʊ.ɚ/ US, /ˈaʊ.ə/ UK), with no /h/ onset.",
    examplePhrases: ["Wait an hour.", "I will be there in an hour."],
    limits: {
      tts: "Browser TTS cannot provide a controlled /h/-versus-zero contrast for 'hour' because 'our' is a homophone; voice and glottal onset vary.",
      speechRecognition:
        "A transcript 'hour' or 'our' cannot prove whether an extra /h/ was pronounced; the transcript is not a phonetic score.",
    },
  },
  {
    id: "h-2",
    category: "h_sounds",
    categoryLabel: "Silent & Aspirated H",
    targetWord: "house",
    ipa: {
      source: "verified_reference",
      us: "/haʊs/",
      uk: "/haʊs/",
      note: "Heterograph: the noun 'house' is /haʊs/ and the verb 'to house' is /haʊz/. This challenge targets the noun.",
    },
    phenomenon: "Aspirated h /h/ versus omitted h",
    targetSound: "/h/ (voiceless glottal fricative)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective: "Produce an audible /h/ at the start of 'house' and avoid dropping it.",
    contrasts: [
      {
        type: "error_example",
        words: ["house"],
        note: "Dropping /h/ yields 'ouse', which is not a standard English word. This is an error example, not a pair.",
        listeningReliability: "not_suitable",
      },
      {
        type: "minimal_pair",
        words: ["heat", "eat"],
        note: "Related real-word minimal pair contrasting /h/ with zero onset; it trains the same aspiration contrast, not the target word 'house'.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Exhale a soft puff of air at the start for aspirated 'H'. Don't drop the 'H'!",
    examplePhrases: ["My house is small.", "Welcome to my house."],
    limits: {
      tts: "Browser TTS can read 'house', but the missing-h form 'ouse' is a non-word and must not be generated as a model; voice quality varies.",
      speechRecognition:
        "Recognition may still transcribe 'house' if /h/ is weak or omitted; the transcript cannot certify an /h/ sound.",
    },
  },
  {
    id: "h-3",
    category: "h_sounds",
    categoryLabel: "Silent & Aspirated H",
    targetWord: "honest",
    ipa: { source: "verified_reference", us: "/ˈɑn.ɪst/", uk: "/ˈɒn.ɪst/" },
    phenomenon: "Silent letter h in 'honest'",
    targetSound: "silent h (no /h/ onset)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective: "Start 'honest' directly with a vowel and avoid inserting an /h/ sound.",
    contrasts: [
      {
        type: "error_example",
        words: ["honest"],
        note: "'onest' is not a standard English word; this single-word entry is an error example for the silent-h pattern, not a discrimination pair.",
        listeningReliability: "not_suitable",
      },
    ],
    tip: "Silent 'H' — start immediately with 'ON' sound.",
    stressNote: "Stress the first syllable: HON-est (/ˈɑn.ɪst/ US, /ˈɒn.ɪst/ UK).",
    examplePhrases: ["To be honest, I like it.", "She is an honest person."],
    limits: {
      tts: "Browser TTS gives one model of 'honest'; there is no standard-word partner that isolates the omitted /h/.",
      speechRecognition:
        "Recognition may transcribe 'honest' even when an intrusive /h/ is added, so the transcript cannot verify silent h.",
    },
  },
  {
    id: "h-4",
    category: "h_sounds",
    categoryLabel: "Silent & Aspirated H",
    targetWord: "happy",
    ipa: { source: "verified_reference", us: "/ˈhæp.i/", uk: "/ˈhæp.i/" },
    phenomenon: "Aspirated h /h/ at the start of a multisyllabic word",
    targetSound: "/h/ (voiceless glottal fricative)",
    soundPosition: "initial",
    difficulty: "foundation",
    pedagogicalObjective:
      "Breathe out a soft /h/ before the vowel in 'happy' and avoid omitting it.",
    contrasts: [
      {
        type: "error_example",
        words: ["happy"],
        note: "'appy' is not a standard English word; this single-word entry is an error example for omitted /h/, not a discrimination pair.",
        listeningReliability: "not_suitable",
      },
      {
        type: "minimal_pair",
        words: ["hair", "air"],
        note: "Related real-word minimal pair contrasting /h/ with zero onset; it trains the same aspiration contrast, not the target word 'happy'.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Breathe out air gently from the throat before the vowel. Don't omit the 'H'!",
    stressNote: "Stress the first syllable: HAP-py (/ˈhæp.i/).",
    examplePhrases: ["I am happy today.", "She looks happy."],
    limits: {
      tts: "Browser TTS can read 'happy', but 'appy' is not a standard English word and must not be used as a model or discrimination partner.",
      speechRecognition:
        "Recognition may still transcribe 'happy' if /h/ is omitted; the transcript cannot certify an /h/ sound.",
    },
  },
  {
    id: "h-5",
    category: "h_sounds",
    categoryLabel: "Silent & Aspirated H",
    targetWord: "honor",
    ipa: {
      source: "verified_reference",
      us: "/ˈɑn.ɚ/",
      uk: "/ˈɒn.ə/",
      note: "US spelling 'honor'; UK spelling 'honour'. Both have a silent h and no /h/ onset.",
    },
    phenomenon: "Silent letter h in 'honor' / 'honour'",
    targetSound: "silent h (no /h/ onset)",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective: "Start 'honor' directly with a vowel and avoid inserting an /h/ sound.",
    contrasts: [
      {
        type: "error_example",
        words: ["honor"],
        note: "'onor' is not a standard English word; this single-word entry is an error example for the silent-h pattern, not a discrimination pair. UK spelling: 'honour'.",
        listeningReliability: "not_suitable",
      },
    ],
    tip: "Silent 'H' — start immediately with 'ON'.",
    stressNote: "Stress the first syllable: HON-or (/ˈɑn.ɚ/ US, /ˈɒn.ə/ UK).",
    examplePhrases: ["It is an honor to be here.", "That is a great honor."],
    limits: {
      tts: "Browser TTS gives one model of 'honor'; there is no standard-word partner that isolates the omitted /h/, and UK spelling 'honour' may be read with the same pronunciation.",
      speechRecognition:
        "Recognition may transcribe 'honor' even when an intrusive /h/ is added, so the transcript cannot verify silent h.",
    },
  },

  // 5. W vs V
  {
    id: "wv-1",
    category: "w_vs_v",
    categoryLabel: "W vs V Distinction",
    targetWord: "west",
    ipa: { source: "verified_reference", us: "/west/", uk: "/west/" },
    confusablePair: "vest",
    phenomenon: "/w/ labiovelar approximant versus /v/ labiodental fricative",
    targetSound: "/w/ versus /v/",
    soundPosition: "initial",
    difficulty: "foundation",
    pedagogicalObjective:
      "Round the lips for /w/ in 'west' and distinguish it from the tooth-on-lip /v/ in 'vest'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["west", "vest"],
        note: "Real English minimal pair contrasting /w/ with /v/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Round your lips into a small 'O' for 'W'. For 'V', touch your upper teeth to your lower lip.",
    examplePhrases: ["Drive west.", "The wind comes from the west."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "The recognizer may confuse 'west' with 'vest'; the transcript is a lexical proxy, not a labial-articulation score.",
    },
  },
  {
    id: "wv-2",
    category: "w_vs_v",
    categoryLabel: "W vs V Distinction",
    targetWord: "wine",
    ipa: { source: "verified_reference", us: "/waɪn/", uk: "/waɪn/" },
    confusablePair: "vine",
    phenomenon: "/w/ labiovelar approximant versus /v/ labiodental fricative",
    targetSound: "/w/ versus /v/",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Pucker the lips for /w/ in 'wine' without letting the teeth touch the lower lip, and distinguish it from /v/ in 'vine'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["wine", "vine"],
        note: "Real English minimal pair contrasting /w/ with /v/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Pucker lips like a kiss for 'W'. Do NOT let upper teeth touch lower lip.",
    examplePhrases: ["A glass of wine.", "The vine grows fast."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "Recognition may confuse 'wine' with 'vine'; the transcript does not measure lip rounding or labiodental contact.",
    },
  },
  {
    id: "wv-3",
    category: "w_vs_v",
    categoryLabel: "W vs V Distinction",
    targetWord: "wet",
    ipa: { source: "verified_reference", us: "/wet/", uk: "/wet/" },
    confusablePair: "vet",
    phenomenon: "/w/ labiovelar approximant versus /v/ labiodental fricative",
    targetSound: "/w/ versus /v/",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Glide from rounded lips for /w/ in 'wet' and distinguish it from the fricative /v/ in 'vet'.",
    contrasts: [
      {
        type: "minimal_pair",
        words: ["wet", "vet"],
        note: "Real English minimal pair contrasting /w/ with /v/ in initial position.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Glide from rounded lips for 'W'. 'V' requires friction between upper teeth and bottom lip.",
    examplePhrases: ["The floor is wet.", "She is a vet."],
    limits: {
      tts: DEFAULT_TTS_LIMIT,
      speechRecognition:
        "Recognition may confuse 'wet' with 'vet'; the transcript is not a phonetic score.",
    },
  },
  {
    id: "wv-4",
    category: "w_vs_v",
    categoryLabel: "W vs V Distinction",
    targetWord: "wood",
    ipa: {
      source: "verified_reference",
      us: "/wʊd/",
      uk: "/wʊd/",
      note: "Homophone: 'wood' and 'would' are both /wʊd/. This does not affect the /w/-/v/ target but matters when writing sentence prompts.",
    },
    phenomenon: "/w/ labiovelar approximant versus /v/ labiodental fricative",
    targetSound: "/w/ versus /v/",
    soundPosition: "initial",
    difficulty: "intermediate",
    pedagogicalObjective:
      "Form a rounded /w/ in 'wood' with no tooth-on-lip contact, contrasting with /v/.",
    contrasts: [
      {
        type: "error_example",
        words: ["wood"],
        note: "'vood' is not a standard English word; substituting /v/ in 'wood' is an error example, not a pair. 'Wood' and 'would' are homophones.",
        listeningReliability: "not_suitable",
      },
      {
        type: "minimal_pair",
        words: ["worse", "verse"],
        note: "Related real-word minimal pair contrasting /w/ with /v/ in initial position; it trains the same contrast, not the target word 'wood'.",
        listeningReliability: "reliable",
      },
    ],
    tip: "Lips form a tight 'O' for 'W'. No tooth-on-lip contact!",
    examplePhrases: ["This table is made of wood.", "The wood is dry."],
    limits: {
      tts: "Browser TTS can read 'wood', but 'vood' is not a standard English word and must not be used as a model or discrimination partner.",
      speechRecognition:
        "Recognition may transcribe 'wood' as 'would' or 'vood'-like speech as 'wood'; the transcript cannot distinguish the initial consonant reliably.",
    },
  },

  // 6. Word Stress Placement
  {
    id: "stress-1",
    category: "word_stress",
    categoryLabel: "Word Stress Placement",
    targetWord: "record",
    ipa: {
      source: "verified_reference",
      us: "/ˈrɛk.ɚd/ (noun) · /rɪˈkɔrd/ (verb)",
      uk: "/ˈrek.ɔːd/ (noun) · /rɪˈkɔːd/ (verb)",
      note: "Heterograph: noun and verb differ in stress and in vowel quality; US and UK vowels also differ.",
    },
    phenomenon: "Noun–verb word stress contrast",
    targetSound: "word stress (first syllable noun versus second syllable verb)",
    soundPosition: "suprasegmental",
    difficulty: "advanced",
    pedagogicalObjective:
      "Hear and produce first-syllable stress in the noun 'a record' and second-syllable stress in the verb 'to record', without treating lexical recognition as stress assessment.",
    contrasts: [
      {
        type: "stress_contrast",
        words: ["record"],
        note: "Same spelling, two stress patterns: 'a RE-cord' versus 'to re-CORD'. Phrase context can help browser TTS realize the difference, but an isolated word is ambiguous and lexical recognition cannot measure stress.",
        listeningReliability: "conditional",
      },
    ],
    tip: "As a noun ('a record'), stress the FIRST syllable ('RE-cord'). As a verb, stress the SECOND syllable ('re-CORD').",
    stressNote:
      "The noun 'a record' stresses the first syllable (RE-cord); the verb 'to record' stresses the second (re-CORD). A matching transcript is not proof of stress placement.",
    examplePhrases: ["Keep a record of it.", "They record the lesson."],
    limits: {
      tts: "Browser TTS may or may not realize the noun/verb stress difference reliably, even in phrases; an isolated 'record' is ambiguous as a stress model.",
      speechRecognition: STRESS_ASR_LIMIT,
    },
  },
  {
    id: "stress-2",
    category: "word_stress",
    categoryLabel: "Word Stress Placement",
    targetWord: "photograph",
    ipa: {
      source: "verified_reference",
      us: "/ˈfoʊ.tə.ɡræf/ (photograph) · /fəˈtɑɡ.rə.fi/ (photography)",
      uk: "/ˈfəʊ.tə.ɡrɑːf/ (photograph) · /fəˈtɒɡ.rə.fi/ (photography)",
      note: "Same word family, but the two words differ in syllable count, vowels and stress.",
    },
    phenomenon: "Stress shift across a word family",
    targetSound: "word stress shift (/ˈfoʊ.../ versus /fə...ˈtɑɡ.../)",
    soundPosition: "suprasegmental",
    difficulty: "advanced",
    pedagogicalObjective:
      "Hear and produce stress on the first syllable of 'photograph' and on the second syllable of 'photography'.",
    contrasts: [
      {
        type: "family_contrast",
        words: ["photograph", "photography"],
        note: "Related words with different length, vowels and stress: PHO-to-graph versus pho-TOG-ra-phy. This is not a minimal pair, and lexical recognition cannot assess which syllable was stressed.",
        listeningReliability: "conditional",
      },
    ],
    tip: "Stress the 1st syllable in 'PHO-tograph', but the 2nd syllable in 'pho-TOG-raphy'.",
    stressNote:
      "Stress the first syllable in PHO-to-graph and the second syllable in pho-TOG-ra-phy; the transcript only confirms which word was recognized, not stress placement.",
    examplePhrases: ["She took a photograph.", "She loves photography."],
    limits: {
      tts: "Browser TTS can pronounce both words, but their stress contrast is embedded in different syllable counts and vowels; do not present it as an isolated stress-only minimal pair.",
      speechRecognition: STRESS_ASR_LIMIT,
    },
  },
  {
    id: "stress-3",
    category: "word_stress",
    categoryLabel: "Word Stress Placement",
    targetWord: "present",
    ipa: {
      source: "verified_reference",
      us: "/ˈprɛz.ənt/ (noun/adjective) · /prɪˈzɛnt/ (verb)",
      uk: "/ˈprez.ənt/ (noun/adjective) · /prɪˈzent/ (verb)",
      note: "Heterograph: noun/adjective and verb differ in stress and vowel quality.",
    },
    phenomenon: "Noun/adjective–verb word stress contrast",
    targetSound: "word stress (first syllable noun/adjective versus second syllable verb)",
    soundPosition: "suprasegmental",
    difficulty: "advanced",
    pedagogicalObjective:
      "Hear and produce first-syllable stress in 'a present' and second-syllable stress in 'to present', without treating lexical recognition as stress assessment.",
    contrasts: [
      {
        type: "stress_contrast",
        words: ["present"],
        note: "Same spelling, two stress patterns: 'a PRE-sent' versus 'to pre-SENT'. Phrase context can help browser TTS, but lexical recognition cannot measure stress placement.",
        listeningReliability: "conditional",
      },
    ],
    tip: "Stress the first syllable for the gift/noun ('PRE-sent'); stress second for the action ('pre-SENT').",
    stressNote:
      "The noun/adjective 'present' stresses the first syllable (PRE-sent); the verb 'present' stresses the second (pre-SENT). A matching transcript is not proof of stress placement.",
    examplePhrases: ["This is a present.", "They will present the plan."],
    limits: {
      tts: "Browser TTS may or may not realize the noun/verb stress difference reliably, even in phrases; an isolated 'present' is ambiguous as a stress model.",
      speechRecognition: STRESS_ASR_LIMIT,
    },
  },
  {
    id: "stress-4",
    category: "word_stress",
    categoryLabel: "Word Stress Placement",
    targetWord: "object",
    ipa: {
      source: "verified_reference",
      us: "/ˈɑb.dʒekt/ (noun) · /əbˈdʒɛkt/ (verb)",
      uk: "/ˈɒb.dʒekt/ (noun) · /əbˈdʒekt/ (verb)",
      note: "Heterograph: noun and verb differ in stress and unstressed-vowel reduction.",
    },
    phenomenon: "Noun–verb word stress contrast",
    targetSound: "word stress (first syllable noun versus second syllable verb)",
    soundPosition: "suprasegmental",
    difficulty: "advanced",
    pedagogicalObjective:
      "Hear and produce first-syllable stress in the noun 'object' and second-syllable stress in the verb 'object', without treating lexical recognition as stress assessment.",
    contrasts: [
      {
        type: "stress_contrast",
        words: ["object"],
        note: "Same spelling, two stress patterns: 'an OB-ject' versus 'to ob-JECT'. Phrase context can help browser TTS, but lexical recognition cannot measure stress placement.",
        listeningReliability: "conditional",
      },
    ],
    tip: "First syllable emphasis for the noun ('OB-ject'); second syllable for the verb ('ob-JECT').",
    stressNote:
      "The noun 'object' stresses the first syllable (OB-ject); the verb 'object' stresses the second (ob-JECT). A matching transcript is not proof of stress placement.",
    examplePhrases: ["Look at that object.", "I object to that idea."],
    limits: {
      tts: "Browser TTS may or may not realize the noun/verb stress difference reliably, even in phrases; an isolated 'object' is ambiguous as a stress model.",
      speechRecognition: STRESS_ASR_LIMIT,
    },
  },
  {
    id: "stress-5",
    category: "word_stress",
    categoryLabel: "Word Stress Placement",
    targetWord: "import",
    ipa: {
      source: "verified_reference",
      us: "/ˈɪm.pɔrt/ (noun) · /ɪmˈpɔrt/ (verb)",
      uk: "/ˈɪm.pɔːt/ (noun) · /ɪmˈpɔːt/ (verb)",
      note: "Heterograph: noun and verb differ in stress; US and UK vowels also differ.",
    },
    phenomenon: "Noun–verb word stress contrast",
    targetSound: "word stress (first syllable noun versus second syllable verb)",
    soundPosition: "suprasegmental",
    difficulty: "advanced",
    pedagogicalObjective:
      "Hear and produce first-syllable stress in the noun 'import' and second-syllable stress in the verb 'import', without treating lexical recognition as stress assessment.",
    contrasts: [
      {
        type: "stress_contrast",
        words: ["import"],
        note: "Same spelling, two stress patterns: 'an IM-port' versus 'to im-PORT'. Phrase context can help browser TTS, but lexical recognition cannot measure stress placement.",
        listeningReliability: "conditional",
      },
    ],
    tip: "First syllable for the noun ('IM-port'); second syllable for the action ('im-PORT').",
    stressNote:
      "The noun 'import' stresses the first syllable (IM-port); the verb 'import' stresses the second (im-PORT). A matching transcript is not proof of stress placement.",
    examplePhrases: ["This is an import.", "We import coffee."],
    limits: {
      tts: "Browser TTS may or may not realize the noun/verb stress difference reliably, even in phrases; an isolated 'import' is ambiguous as a stress model.",
      speechRecognition: STRESS_ASR_LIMIT,
    },
  },
];

export function getChallengesForCategory(
  categoryId: string,
  count: number,
): PronunciationChallenge[] {
  let list: PronunciationChallenge[];
  if (categoryId === "mixed") {
    list = [...PRONUNCIATION_CHALLENGES].sort(() => Math.random() - 0.5);
  } else {
    list = PRONUNCIATION_CHALLENGES.filter((c) => c.category === categoryId);
  }
  return list.slice(0, count);
}
