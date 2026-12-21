// Anki TSV export with dynamic filename.

export interface ExportableCard {
  word: string;
  ipa: string;
  pos: string;
  level: string;
  definition: string;
  french: string;
  grammar: string;
  examples: string;
  cloze: string;
  speaking_q1: string;
  speaking_a1: string;
  speaking_q2: string;
  speaking_a2: string;
}

/** Nullable card-row shape accepted by the exporter (list rows or full rows). */
export interface ExportableCardSource {
  word: string;
  ipa?: string | null;
  pos?: string | null;
  level?: string | null;
  definition?: string | null;
  french?: string | null;
  grammar?: string | null;
  examples?: string | null;
  cloze?: string | null;
  speaking_q1?: string | null;
  speaking_a1?: string | null;
  speaking_q2?: string | null;
  speaking_a2?: string | null;
}

/** Single mapping used by every export entry point so columns never drift. */
export function toExportableCard(card: ExportableCardSource): ExportableCard {
  return {
    word: card.word,
    ipa: card.ipa ?? "",
    pos: card.pos ?? "",
    level: card.level ?? "",
    definition: card.definition ?? "",
    french: card.french ?? "",
    grammar: card.grammar ?? "",
    examples: card.examples ?? "",
    cloze: card.cloze ?? "",
    speaking_q1: card.speaking_q1 ?? "",
    speaking_a1: card.speaking_a1 ?? "",
    speaking_q2: card.speaking_q2 ?? "",
    speaking_a2: card.speaking_a2 ?? "",
  };
}

const HEADER = [
  "#separator:tab",
  "#html:true",
  "#columns:Word\tIPA\tPOS\tLevel\tDefinition\tFrench\tGrammar\tExamples\tCloze\tSpeakingQ1\tSpeakingA1\tSpeakingQ2\tSpeakingA2",
].join("\n");

function esc(s: string): string {
  // Anki TSV: tabs delimit rows; a physical newline ends the row.
  // Fields already contain valid HTML (<ul>, <ol>, <p>, <span>, <br>) that
  // must stay on ONE physical line. Collapse any stray whitespace/newlines.
  return (s || "").replace(/\r?\n/g, " ").replace(/\t/g, " ").replace(/\s+/g, " ").trim();
}

export function buildTsv(cards: ExportableCard[]): string {
  const rows = cards.map((c) =>
    [
      c.word,
      c.ipa,
      c.pos,
      c.level,
      c.definition,
      c.french,
      c.grammar,
      c.examples,
      c.cloze,
      c.speaking_q1,
      c.speaking_a1,
      c.speaking_q2,
      c.speaking_a2,
    ]
      .map(esc)
      .join("\t"),
  );
  return HEADER + "\n" + rows.join("\n") + "\n";
}

export function slugify(s: string): string {
  return (
    (s || "card")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "card"
  );
}

export function filenameFor(cards: ExportableCard[]): string {
  if (cards.length === 0) return "vocab.tsv";
  const first = slugify(cards[0].word);
  if (cards.length === 1) return `${first}.tsv`;
  return `${first}-et-${cards.length - 1}-autres.tsv`;
}

export function downloadTsv(cards: ExportableCard[]): void {
  const blob = new Blob([buildTsv(cards)], { type: "text/tab-separated-values;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filenameFor(cards);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
