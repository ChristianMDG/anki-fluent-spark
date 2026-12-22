import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  evaluateProductionWithRules,
  parseProductionFeedback,
  productionAcceptableFromDimensions,
  type ProductionFeedback,
} from "./mastery";

const AI_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
const AI_MODEL = "google/gemini-2.5-flash";

const DIMENSION_STATUSES = ["ok", "partial", "issue", "unverified"] as const;

const dimensionSchema = z.object({
  status: z.enum(DIMENSION_STATUSES),
  feedback: z.string().trim().min(1).max(600),
});

const aiFeedbackSchema = z.object({
  meaning: dimensionSchema,
  grammar: dimensionSchema,
  naturalness: dimensionSchema,
  appropriateness: dimensionSchema,
  improvedVersion: z.string().trim().max(800).nullable().optional(),
  summary: z.string().trim().max(600).optional(),
});

const PRODUCTION_SYSTEM = `You evaluate a French-speaking English learner's written sentence using a target vocabulary item.
Return ONLY valid JSON, no markdown, no preamble:
{
  "meaning": {"status":"ok|partial|issue","feedback":"..."},
  "grammar": {"status":"ok|partial|issue","feedback":"..."},
  "naturalness": {"status":"ok|partial|issue","feedback":"..."},
  "appropriateness": {"status":"ok|partial|issue","feedback":"..."},
  "improvedVersion": "a natural improved version (or null if already good)",
  "summary": "one concise encouraging sentence"
}

Rules:
- Evaluate the WRITTEN sentence only. Never assess or mention pronunciation, accent, or speaking audio.
- meaning: does the sentence use the target word/expression with a correct meaning?
- grammar: grammar, spelling, tense, agreement, word order, punctuation.
- naturalness: does it sound like something a fluent speaker would naturally say? Suggest collocations/phrasing when awkward.
- appropriateness: does register/tone fit the given context or level (formal/neutral/casual)?
- Use "issue" for a real problem, "partial" for minor/uncertain issues, "ok" when it meets expectations.
- Be constructive and concise; each feedback field 1-2 sentences.
- improvedVersion must preserve the learner's intended idea.`;

async function callAI(system: string, user: string): Promise<string> {
  const apiKey = process.env.LOVABLE_API_KEY;
  if (!apiKey) throw new Error("LOVABLE_API_KEY is not configured");
  const res = await fetch(AI_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AI Gateway ${res.status}: ${text.slice(0, 200)}`);
  }
  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return json.choices?.[0]?.message?.content ?? "";
}

function parseJsonFromText(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?|```/gi, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("No JSON object found in AI response");
  return JSON.parse(match[0]);
}

export const evaluateVocabularyProduction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      word: string;
      definition?: string | null;
      level?: string | null;
      context?: string | null;
      sentence: string;
    }) =>
      z
        .object({
          word: z.string().trim().min(1).max(120),
          definition: z.string().max(600).nullable().optional(),
          level: z.string().max(10).nullable().optional(),
          context: z.string().max(500).nullable().optional(),
          sentence: z.string().trim().min(1).max(600),
        })
        .parse(d),
  )
  .handler(async ({ data }): Promise<ProductionFeedback> => {
    const fallback = () =>
      evaluateProductionWithRules({
        word: data.word,
        definition: data.definition,
        sentence: data.sentence,
      });

    const user = [
      `Target word/expression: "${data.word}"`,
      `Definition: ${data.definition || "not stored"}`,
      `Learner level: ${data.level || "B1"}`,
      `Context prompt: ${data.context || "Write a natural sentence using the target item."}`,
      `Learner sentence: "${data.sentence}"`,
    ].join("\n");

    try {
      const raw = await callAI(PRODUCTION_SYSTEM, user);
      const parsed = aiFeedbackSchema.parse(parseJsonFromText(raw));
      const acceptable = productionAcceptableFromDimensions({
        meaning: parsed.meaning.status,
        grammar: parsed.grammar.status,
        naturalness: parsed.naturalness.status,
        appropriateness: parsed.appropriateness.status,
        evaluator: "ai",
      });
      const feedback: ProductionFeedback = {
        evaluator: "ai",
        acceptable,
        meaning: parsed.meaning,
        grammar: parsed.grammar,
        naturalness: parsed.naturalness,
        appropriateness: parsed.appropriateness,
        improvedVersion: parsed.improvedVersion?.trim() || null,
        summary:
          parsed.summary?.trim() ||
          (acceptable
            ? "Your sentence was accepted across all four dimensions."
            : "Review the feedback and try another sentence."),
      };
      // Defensive round-trip through the shared normalizer.
      return parseProductionFeedback(feedback) ?? fallback();
    } catch {
      // Honest offline fallback: basic rule checks only, with naturalness and
      // appropriateness explicitly marked unverified.
      return fallback();
    }
  });
