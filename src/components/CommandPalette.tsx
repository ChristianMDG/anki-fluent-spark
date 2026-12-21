import { useEffect, useMemo, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Home,
  Library,
  Mic,
  NotebookPen,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Video,
  Volume2,
} from "lucide-react";
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VocabPreviewModal } from "@/components/VocabPreviewModal";
import { FullLessonModal } from "@/components/FullLessonModal";
import type { CardRow } from "@/components/VocabCard";
import { PRACTICE_MODULES } from "@/components/ModuleCard";
import { supabase } from "@/integrations/supabase/client";

type PaletteRoute =
  | "/home"
  | "/library"
  | "/practice"
  | "/shadowing"
  | "/fluency"
  | "/grammar"
  | "/pronunciation"
  | "/reading"
  | "/review"
  | "/fluency/journal";

interface GoToItem {
  to: PaletteRoute;
  label: string;
  icon: typeof Home;
  hint?: string;
}

const MODULE_ICONS: Record<string, typeof Home> = {
  shadowing: Video,
  fluency: Mic,
  grammar: Pencil,
  reading: BookOpen,
  pronunciation: Volume2,
};

interface LessonTarget {
  cardId: string;
  word: string;
  ipa: string;
  level: string;
}

export function CommandPalette({
  open,
  onOpenChange,
  dueCount,
  onAddWord,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dueCount: number;
  onAddWord: () => void;
}) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const [previewCard, setPreviewCard] = useState<CardRow | null>(null);
  const [lessonTarget, setLessonTarget] = useState<LessonTarget | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebounced("");
    }
  }, [open]);

  const goToItems = useMemo<GoToItem[]>(() => {
    const modules: GoToItem[] = PRACTICE_MODULES.map((m) => ({
      to: m.to,
      label: m.title,
      icon: MODULE_ICONS[m.id] ?? Sparkles,
      hint: "Module",
    }));
    return [
      { to: "/home", label: "Home", icon: Home },
      { to: "/library", label: "Library", icon: Library },
      { to: "/practice", label: "Practice", icon: Sparkles },
      ...modules,
      { to: "/review", label: "Review", icon: RotateCcw },
    ];
  }, []);

  const wordsQuery = useQuery({
    queryKey: ["command-palette", "words", debounced.trim().toLowerCase()],
    queryFn: async (): Promise<CardRow[]> => {
      const q = debounced.trim();
      if (!q) return [];
      const safe = q.replace(/[,()]/g, " ").replace(/[\\%_]/g, "\\$&");
      const pattern = `%${safe}%`;
      const { data, error } = await supabase
        .from("cards")
        .select("*")
        .or(`word.ilike.${pattern},definition.ilike.${pattern},french.ilike.${pattern}`)
        .order("created_at", { ascending: false })
        .limit(8);
      if (error) throw error;
      return (data ?? []) as CardRow[];
    },
    enabled: open && debounced.trim().length > 0,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing) return;

      if (e.key === "?") {
        e.preventDefault();
        setHelpOpen(true);
        return;
      }
      if (e.key === "/" && pathname === "/library") {
        const el = document.getElementById("library-search");
        if (el instanceof HTMLInputElement) {
          e.preventDefault();
          el.focus();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenChange, open, pathname]);

  function go(to: PaletteRoute) {
    onOpenChange(false);
    void navigate({ to });
  }

  function openCard(card: CardRow) {
    onOpenChange(false);
    setPreviewCard(card);
  }

  const wordResults = wordsQuery.data ?? [];
  const searchingWords = debounced.trim().length > 0;

  return (
    <>
      <CommandDialog open={open} onOpenChange={onOpenChange}>
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search actions, pages and your vocabulary cards. Press Escape to close.
        </DialogDescription>
        <Command
          aria-label="Command palette"
          className="bg-[#0d0605]/95 text-white"
          shouldFilter
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search actions, pages or words…"
            aria-label="Search commands, pages and words"
          />
          <CommandList aria-label="Command results" className="max-h-[60vh]">
            <CommandGroup heading="Actions">
              <CommandItem
                value="add word quick add new card"
                onSelect={() => {
                  onOpenChange(false);
                  onAddWord();
                }}
              >
                <Plus className="text-[var(--color-crimson)]" />
                <span>Add word</span>
                <CommandShortcut>n</CommandShortcut>
              </CommandItem>
              <CommandItem value="start review due cards" onSelect={() => go("/review")}>
                <RotateCcw className="text-[var(--color-crimson)]" />
                <span>
                  Start review{dueCount > 0 ? ` (${dueCount} due)` : ""}
                </span>
                <CommandShortcut>{dueCount}</CommandShortcut>
              </CommandItem>
              <CommandItem value="open fluency journal" onSelect={() => go("/fluency/journal")}>
                <NotebookPen className="text-[var(--color-gold)]" />
                <span>Open Journal</span>
              </CommandItem>
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="Go to">
              {goToItems.map((item) => {
                const Icon = item.icon;
                return (
                  <CommandItem
                    key={item.to}
                    value={`go to ${item.label} ${item.hint ?? ""}`}
                    onSelect={() => go(item.to)}
                  >
                    <Icon />
                    <span>{item.label}</span>
                    {item.hint && <CommandShortcut>{item.hint}</CommandShortcut>}
                  </CommandItem>
                );
              })}
            </CommandGroup>

            {searchingWords && (
              <>
                <CommandSeparator />
                <CommandGroup heading="Words">
                  {wordsQuery.isLoading && (
                    <div className="px-2 py-2 text-xs text-muted-foreground">Searching…</div>
                  )}
                  {!wordsQuery.isLoading && wordResults.length === 0 && (
                    <div className="px-2 py-2 text-xs text-muted-foreground">No matching words.</div>
                  )}
                  {wordResults.map((card) => (
                    <CommandItem
                      key={card.id}
                      value={`${card.word} ${card.definition ?? ""} ${card.french ?? ""}`}
                      onSelect={() => openCard(card)}
                    >
                      <span className="font-semibold">{card.word}</span>
                      {card.level && (
                        <span className="text-[10px] text-[var(--color-gold)]">{card.level}</span>
                      )}
                      {card.definition && (
                        <span className="ml-auto truncate max-w-[45%] text-xs text-muted-foreground">
                          {card.definition}
                        </span>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
          <div className="border-t border-white/10 px-3 py-2 text-[10px] text-muted-foreground flex items-center justify-between">
            <span>↑↓ navigate · Enter select · Esc close</span>
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              className="hover:text-white transition-colors"
            >
              Shortcuts ?
            </button>
          </div>
        </Command>
      </CommandDialog>

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent className="glass-panel bg-[#0d0605]/95 border-[color:var(--color-border)]/50 max-w-sm">
          <DialogHeader>
            <DialogTitle className="font-audiowide text-sm uppercase tracking-wider text-white">
              Keyboard shortcuts
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Quick navigation without leaving the keyboard.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-2 text-sm">
            {[
              ["Ctrl / ⌘ + K", "Open command palette"],
              ["n", "Quick add a word (ignored while typing)"],
              ["/", "Focus Library search"],
              ["?", "Show this shortcuts help"],
              ["Esc", "Close dialogs and palette"],
              ["↑ / ↓ · Enter", "Navigate and select in palette"],
            ].map(([keys, label]) => (
              <li key={keys} className="flex items-center justify-between gap-3">
                <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 font-mono text-[11px] text-[var(--color-gold)]">
                  {keys}
                </kbd>
                <span className="text-xs text-neutral-300 text-right">{label}</span>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      {previewCard && (
        <VocabPreviewModal
          word={previewCard.word}
          card={previewCard}
          onOpenFullLesson={() => {
            setLessonTarget({
              cardId: previewCard.id,
              word: previewCard.word,
              ipa: previewCard.ipa ?? "",
              level: previewCard.level ?? "",
            });
            setPreviewCard(null);
          }}
          onClose={() => setPreviewCard(null)}
        />
      )}

      {lessonTarget && (
        <FullLessonModal
          cardId={lessonTarget.cardId}
          word={lessonTarget.word}
          ipa={lessonTarget.ipa}
          level={lessonTarget.level}
          onClose={() => setLessonTarget(null)}
        />
      )}
    </>
  );
}
