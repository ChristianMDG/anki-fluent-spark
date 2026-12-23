import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, RefreshCw, Volume2, Check, Loader2 } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { generateFullLesson, type FullLesson } from "@/lib/vocab.functions";
import { setCardNeedsReview } from "@/lib/queries";
import { invalidateReviewBadges, patchLibraryCardCache } from "@/lib/card-cache";
import { speakEnglish } from "@/lib/speech";
import { AI_IPA_SUGGESTION_LABEL } from "@/lib/pronunciation-library";
import { useDialogA11y } from "@/hooks/use-dialog-a11y";
import { toast } from "sonner";

interface Props {
  cardId: string;
  word: string;
  ipa: string;
  ipaIsAiSuggestion?: boolean;
  level: string;
  initialNeedsReview?: boolean;
  onReviewChange?: (v: boolean) => void;
  onClose: () => void;
}

const SECTIONS = [
  { id: "explanation", label: "Explanation" },
  { id: "pronunciation", label: "Pronunciation" },
  { id: "register", label: "Context" },
  { id: "syn", label: "Synonyms" },
  { id: "idioms", label: "Idioms" },
  { id: "mistakes", label: "Mistakes" },
  { id: "collocations", label: "Collocations" },
  { id: "reading", label: "Reading" },
  { id: "dialogue", label: "Dialogue" },
  { id: "speak", label: "Speak" },
  { id: "quiz", label: "Quiz" },
] as const;

export function FullLessonModal({
  cardId,
  word,
  ipa,
  ipaIsAiSuggestion = false,
  level,
  initialNeedsReview,
  onReviewChange,
  onClose,
}: Props) {
  const genFn = useServerFn(generateFullLesson);
  const qc = useQueryClient();
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [activeSection, setActiveSection] = useState<string>("explanation");
  const [needsReview, setNeedsReview] = useState<boolean>(!!initialNeedsReview);

  useDialogA11y({ containerRef: dialogRef, onClose });

  async function updateReviewFlag(next: boolean, successMessage?: string) {
    const previous = needsReview;
    setNeedsReview(next);
    onReviewChange?.(next);
    patchLibraryCardCache(qc, cardId, { needs_review: next });
    try {
      await setCardNeedsReview(cardId, next);
      invalidateReviewBadges(qc);
      if (successMessage) toast.success(successMessage);
    } catch (err) {
      setNeedsReview(previous);
      onReviewChange?.(previous);
      patchLibraryCardCache(qc, cardId, { needs_review: previous });
      toast.error(err instanceof Error ? err.message : "Could not update the review flag.");
    }
  }

  function flagReview() {
    if (needsReview) return;
    void updateReviewFlag(true);
  }

  function clearReview() {
    if (!needsReview) return;
    void updateReviewFlag(false, "Marked as reviewed");
  }

  const query = useQuery({
    queryKey: ["lesson", cardId],
    queryFn: () => genFn({ data: { cardId } }) as Promise<FullLesson>,
    staleTime: Infinity,
  });

  const regenerate = useMutation({
    mutationFn: () => genFn({ data: { cardId, force: true } }) as Promise<FullLesson>,
    onSuccess: (fresh) => {
      qc.setQueryData(["lesson", cardId], fresh);
      toast.success("Lesson regenerated");
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not regenerate lesson."),
  });

  useEffect(() => {
    const c = scrollRef.current;
    if (!c || !query.data) return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActiveSection(e.target.id);
        }
      },
      { root: c, rootMargin: "-40% 0px -55% 0px", threshold: 0 },
    );
    SECTIONS.forEach((s) => {
      const el = c.querySelector(`#${s.id}`);
      if (el) obs.observe(el);
    });
    return () => obs.disconnect();
  }, [query.data]);

  function speak(text: string) {
    speakEnglish(text, 0.95);
  }

  const scrollTo = (id: string) => {
    scrollRef.current?.querySelector(`#${id}`)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  };

  const lesson = query.data;

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-md flex md:items-center md:p-6">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="glass-panel w-full h-full md:h-[92vh] md:max-w-3xl md:mx-auto flex flex-col overflow-hidden"
      >
        <header className="sticky top-0 z-10 flex items-center justify-between p-4 md:p-5 border-b border-[color:var(--color-border)] bg-black/40 backdrop-blur">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 id={titleId} className="text-xl md:text-2xl font-bold truncate">
                {word}
              </h2>
              {word && (
                <button
                  type="button"
                  onClick={() => speak(word)}
                  title="Pronounce"
                  aria-label={`Pronounce ${word}`}
                  className="p-1.5 rounded-md text-muted-foreground hover:text-[color:var(--color-gold)] hover:bg-white/5 transition shrink-0"
                >
                  <Volume2 size={16} />
                </button>
              )}
            </div>
            <div className="text-xs text-muted-foreground mt-0.5 flex gap-2 items-center">
              {ipa && <span className="font-mono">{ipa}</span>}
              {ipa && ipaIsAiSuggestion && (
                <span
                  title={AI_IPA_SUGGESTION_LABEL}
                  className="label-mono text-[8px] tracking-[0.12em] text-amber-300/80 border border-amber-400/30 rounded px-1 py-0.5"
                >
                  AI suggestion
                </span>
              )}
              {level && <span className="label-mono text-[color:var(--color-gold)]">{level}</span>}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {needsReview && (
              <button
                type="button"
                onClick={clearReview}
                className="hidden sm:flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-amber-500/40 text-amber-300 hover:bg-amber-500/10 transition"
              >
                <Check size={13} /> Mark as reviewed
              </button>
            )}
            <button
              type="button"
              data-autofocus
              onClick={onClose}
              aria-label="Close lesson"
              className="p-2 hover:bg-white/10 rounded-lg"
            >
              <X size={20} />
            </button>
          </div>
        </header>

        {lesson && (
          <nav
            aria-label="Lesson sections"
            className="border-b border-[color:var(--color-border)] overflow-x-auto"
          >
            <div className="flex gap-1 px-4 py-2 min-w-max">
              {SECTIONS.map((s) => (
                <button
                  type="button"
                  key={s.id}
                  onClick={() => scrollTo(s.id)}
                  aria-current={activeSection === s.id ? "true" : undefined}
                  className={`text-xs px-2.5 py-1 rounded-md label-mono transition ${
                    activeSection === s.id
                      ? "bg-[color:var(--color-crimson)]/40 text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </nav>
        )}

        <div ref={scrollRef} className="flex-1 overflow-y-auto">
          <div className="max-w-[640px] mx-auto px-5 md:px-8 py-6 space-y-8">
            {query.isLoading && <LoadingLesson />}
            {query.isError && (
              <div className="text-center py-12" role="alert">
                <p className="text-destructive-foreground">
                  Error:{" "}
                  {query.error instanceof Error ? query.error.message : "Could not load lesson"}
                </p>
                <button
                  type="button"
                  onClick={() => void query.refetch()}
                  className="btn-crimson mt-4 rounded-lg px-4 py-2"
                >
                  Retry
                </button>
              </div>
            )}
            {lesson && (
              <>
                <Section id="explanation" title="Explanation">
                  <p className="leading-relaxed">{lesson.explanation}</p>
                </Section>

                <Section id="pronunciation" title="Pronunciation">
                  <p className="leading-relaxed">{lesson.pronunciationTips}</p>
                </Section>

                <Section id="register" title="Depending on context">
                  <div className="space-y-2">
                    {lesson.registerVariants?.map((v, i) => (
                      <div
                        key={i}
                        className={`p-3 rounded-lg border-l-4 ${
                          v.register === "formal"
                            ? "border-blue-400 bg-blue-950/20"
                            : v.register === "casual"
                              ? "border-emerald-400 bg-emerald-950/20"
                              : "border-amber-400 bg-amber-950/20"
                        }`}
                      >
                        <p className="label-mono mb-1">{v.register}</p>
                        <p>{v.example}</p>
                      </div>
                    ))}
                  </div>
                </Section>

                <Section id="syn" title="Synonyms & Antonyms">
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <p className="label-mono mb-2">Synonyms</p>
                      <ul className="space-y-1.5 text-sm">
                        {lesson.synonyms?.map((s, i) => (
                          <li key={i}>
                            <span className="font-semibold text-[color:var(--color-gold)]">
                              {s.word}
                            </span>
                            <span className="text-muted-foreground"> — {s.nuance}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="label-mono mb-2">Antonyms</p>
                      <ul className="space-y-1.5 text-sm">
                        {lesson.antonyms?.map((s, i) => (
                          <li key={i}>
                            <span className="font-semibold text-[color:var(--color-gold)]">
                              {s.word}
                            </span>
                            <span className="text-muted-foreground"> — {s.nuance}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </Section>

                <Section id="idioms" title="Related idioms">
                  <ul className="space-y-2">
                    {lesson.relatedIdioms?.map((it, i) => (
                      <li key={i}>
                        <p className="font-semibold">{it.phrase}</p>
                        <p className="text-sm text-muted-foreground">{it.meaning}</p>
                      </li>
                    ))}
                  </ul>
                </Section>

                <Section id="mistakes" title="Common mistakes">
                  <ul className="list-disc pl-5 space-y-1.5 text-sm">
                    {lesson.commonMistakes?.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                </Section>

                <Section id="collocations" title="Collocations">
                  <div className="flex flex-wrap gap-2">
                    {lesson.collocations?.map((c, i) => (
                      <span key={i} className="px-3 py-1 rounded-full bg-white/5 text-sm">
                        {c}
                      </span>
                    ))}
                  </div>
                </Section>

                <Section id="reading" title="Reading">
                  <button
                    type="button"
                    onClick={() => speak(lesson.readingPassage)}
                    className="text-xs flex items-center gap-1 mb-2 text-muted-foreground hover:text-foreground"
                  >
                    <Volume2 size={14} /> Listen
                  </button>
                  <p className="leading-relaxed">{highlightWord(lesson.readingPassage, word)}</p>
                </Section>

                <Section id="dialogue" title={lesson.dialogue?.title || "Dialogue"}>
                  <button
                    type="button"
                    onClick={() =>
                      speak(lesson.dialogue.lines.map((l) => `${l.speaker}: ${l.text}`).join(". "))
                    }
                    className="text-xs flex items-center gap-1 mb-3 text-muted-foreground hover:text-foreground"
                  >
                    <Volume2 size={14} /> Listen to dialogue
                  </button>
                  <div className="space-y-2">
                    {lesson.dialogue?.lines.map((l, i) => (
                      <div
                        key={i}
                        className={`flex ${l.speaker === "A" ? "justify-start" : "justify-end"}`}
                      >
                        <div
                          className={`max-w-[80%] p-3 rounded-2xl text-sm ${
                            l.speaker === "A"
                              ? "bg-white/5 rounded-bl-none"
                              : "bg-[color:var(--color-crimson)]/30 rounded-br-none"
                          }`}
                        >
                          <p className="label-mono mb-0.5">{l.speaker}</p>
                          {l.text}
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>

                <Section id="speak" title="Speak it out" tone="orange">
                  <ul className="space-y-3">
                    {lesson.speakingPrompts?.map((p, i) => (
                      <li
                        key={i}
                        className="p-3 rounded-lg bg-amber-950/20 border border-amber-500/30"
                      >
                        {p}
                      </li>
                    ))}
                  </ul>
                </Section>

                <Section id="quiz" title="Quiz" tone="red">
                  <Quiz quiz={lesson.quiz} onWrong={flagReview} />
                </Section>

                <div className="pt-4 border-t border-[color:var(--color-border)]">
                  <button
                    type="button"
                    onClick={() => regenerate.mutate()}
                    disabled={regenerate.isPending}
                    className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    {regenerate.isPending ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    {regenerate.isPending ? "Regenerating lesson…" : "Regenerate lesson"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Section({
  id,
  title,
  tone,
  children,
}: {
  id: string;
  title: string;
  tone?: "orange" | "red";
  children: React.ReactNode;
}) {
  const bg =
    tone === "orange"
      ? "bg-amber-950/10 border-amber-500/20"
      : tone === "red"
        ? "bg-red-950/15 border-red-500/25"
        : "";
  return (
    <section id={id} className={`scroll-mt-4 ${bg ? `p-5 rounded-xl border ${bg}` : ""}`}>
      <h3 className="text-lg font-semibold mb-3">{title}</h3>
      {children}
    </section>
  );
}

function Quiz({ quiz, onWrong }: { quiz: FullLesson["quiz"]; onWrong?: () => void }) {
  return (
    <div className="space-y-5">
      {quiz?.map((q, i) => (
        <QuizItem key={i} q={q} onWrong={onWrong} />
      ))}
    </div>
  );
}

function QuizItem({ q, onWrong }: { q: FullLesson["quiz"][number]; onWrong?: () => void }) {
  const [picked, setPicked] = useState<number | null>(null);
  return (
    <div>
      <p className="font-medium mb-2">{q.question}</p>
      <div className="space-y-1.5">
        {q.options.map((opt, i) => {
          const isCorrect = i === q.correctIndex;
          const revealed = picked !== null;
          return (
            <button
              type="button"
              key={i}
              disabled={revealed}
              onClick={() => {
                setPicked(i);
                if (i !== q.correctIndex) onWrong?.();
              }}
              className={`w-full text-left px-3 py-2 rounded-lg text-sm border transition ${
                revealed
                  ? isCorrect
                    ? "border-emerald-500 bg-emerald-950/30 text-emerald-200"
                    : picked === i
                      ? "border-red-500 bg-red-950/30 text-red-200"
                      : "border-[color:var(--color-border)] opacity-60"
                  : "border-[color:var(--color-border)] hover:border-[color:var(--color-crimson-glow)]"
              }`}
            >
              {opt}
            </button>
          );
        })}
      </div>
      {picked !== null && <p className="text-sm text-muted-foreground mt-2">{q.explanation}</p>}
    </div>
  );
}

function highlightWord(text: string, word: string) {
  if (!word) return text;
  const parts = text.split(new RegExp(`(${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"));
  return parts.map((p, i) =>
    p.toLowerCase() === word.toLowerCase() ? (
      <span key={i} className="word-target">
        {p}
      </span>
    ) : (
      <span key={i}>{p}</span>
    ),
  );
}

function LoadingLesson() {
  return (
    <div className="space-y-4 animate-pulse" role="status" aria-label="Generating lesson">
      <div className="h-4 bg-white/5 rounded w-1/3" />
      <div className="h-3 bg-white/5 rounded" />
      <div className="h-3 bg-white/5 rounded w-4/5" />
      <div className="h-3 bg-white/5 rounded w-3/5" />
      <p className="text-center text-muted-foreground text-sm pt-8">Generating lesson…</p>
    </div>
  );
}
