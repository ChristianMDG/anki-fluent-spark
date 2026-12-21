import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  BookOpen,
  Mic,
  Pencil,
  Video,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import {
  fetchFluencyStatus,
  fetchGrammarReadyCount,
  fetchPronunciationStatus,
  fetchReadingStatus,
  fetchShadowingStatus,
  QUERY_FRESHNESS,
} from "@/lib/queries";

export type PracticeModuleId = "shadowing" | "fluency" | "grammar" | "reading" | "pronunciation";

export interface PracticeModule {
  id: PracticeModuleId;
  title: string;
  description: string;
  to: "/shadowing" | "/fluency" | "/grammar" | "/reading" | "/pronunciation";
  icon: LucideIcon;
  /** Optional secondary destination shown inside the card (e.g. Fluency Journal). */
  secondary?: { to: "/fluency/journal"; label: string };
}

export const PRACTICE_MODULES: PracticeModule[] = [
  {
    id: "shadowing",
    title: "Shadowing",
    description: "Listen, repeat, compare your pitch and rhythm.",
    to: "/shadowing",
    icon: Video,
  },
  {
    id: "fluency",
    title: "Fluency",
    description: "Timed speaking sessions with a personal journal.",
    to: "/fluency",
    icon: Mic,
    secondary: { to: "/fluency/journal", label: "Open Journal" },
  },
  {
    id: "grammar",
    title: "Grammar",
    description: "Drill patterns from your own vocabulary cards.",
    to: "/grammar",
    icon: Pencil,
  },
  {
    id: "reading",
    title: "Reading",
    description: "Read graded classics and capture words in context.",
    to: "/reading",
    icon: BookOpen,
  },
  {
    id: "pronunciation",
    title: "Pronunciation",
    description: "Target the sounds that are hardest for French speakers.",
    to: "/pronunciation",
    icon: Volume2,
  },
];

interface StatusConfig {
  queryKey: readonly unknown[];
  queryFn: () => Promise<string | number>;
  format: (data: string | number) => string;
}

const STATUS_CONFIG: Record<PracticeModuleId, StatusConfig> = {
  shadowing: {
    queryKey: ["module-status", "shadowing"],
    queryFn: fetchShadowingStatus,
    format: (data) => String(data),
  },
  fluency: {
    queryKey: ["module-status", "fluency"],
    queryFn: fetchFluencyStatus,
    format: (data) => String(data),
  },
  grammar: {
    queryKey: ["cards", "grammar-ready-count"],
    queryFn: fetchGrammarReadyCount,
    format: (data) => {
      const count = typeof data === "number" ? data : 0;
      return count > 0
        ? `${count} word${count === 1 ? "" : "s"} to drill`
        : "No words to drill yet";
    },
  },
  reading: {
    queryKey: ["module-status", "reading"],
    queryFn: fetchReadingStatus,
    format: (data) => String(data),
  },
  pronunciation: {
    queryKey: ["module-status", "pronunciation"],
    queryFn: fetchPronunciationStatus,
    format: (data) => String(data),
  },
};

export function ModuleCard({ module }: { module: PracticeModule }) {
  const config = STATUS_CONFIG[module.id];
  const status = useQuery({
    queryKey: config.queryKey,
    queryFn: config.queryFn,
    staleTime: QUERY_FRESHNESS.moduleStatus,
    placeholderData: keepPreviousData,
  });
  const Icon = module.icon;
  const statusText = status.isError
    ? "Status unavailable"
    : status.data !== undefined
      ? config.format(status.data)
      : null;

  return (
    <div className="glass-panel rounded-2xl bg-black/40 border border-[var(--color-border)]/40 hover:border-[var(--color-crimson)]/60 transition-all duration-300 relative overflow-hidden group flex flex-col">
      <Link to={module.to} className="flex-1 p-4 flex flex-col gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-crimson)] rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="w-10 h-10 rounded-xl border border-[var(--color-crimson)]/40 bg-black/60 flex items-center justify-center shrink-0 group-hover:border-[var(--color-crimson)] transition-colors">
            <Icon size={18} className="text-[var(--color-crimson)] group-hover:text-white transition-colors" />
          </div>
          <ArrowUpRight
            size={15}
            className="text-muted-foreground/50 group-hover:text-[var(--color-gold)] transition-colors shrink-0"
          />
        </div>

        <div className="space-y-1 min-w-0">
          <h3 className="font-audiowide text-xs uppercase tracking-wider text-white">
            {module.title}
          </h3>
          <p className="text-xs text-muted-foreground leading-snug">{module.description}</p>
        </div>

        {/* ONE live status line */}
        <p className="mt-auto text-[11px] text-[var(--color-gold)]/90 truncate min-h-[16px]" title={statusText ?? undefined}>
          {statusText === null ? (
            <span className="inline-block h-3 w-32 bg-white/5 rounded animate-pulse align-middle" />
          ) : (
            statusText
          )}
        </p>
      </Link>

      {module.secondary && (
        <div className="px-4 pb-3 -mt-1">
          <Link
            to={module.secondary.to}
            className="inline-flex items-center gap-1 text-[10px] label-mono tracking-wider uppercase text-muted-foreground hover:text-[var(--color-gold)] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-crimson)] rounded"
          >
            {module.secondary.label} →
          </Link>
        </div>
      )}
    </div>
  );
}

/** Prefetch every module status (used by the Practice route loader). */
export async function ensureModuleStatuses(queryClient: {
  ensureQueryData: (opts: { queryKey: readonly unknown[]; queryFn: () => Promise<string | number> }) => Promise<unknown>;
}): Promise<void> {
  await Promise.all(
    PRACTICE_MODULES.map((module) => {
      const config = STATUS_CONFIG[module.id];
      return queryClient.ensureQueryData({
        queryKey: config.queryKey,
        queryFn: config.queryFn,
      });
    }),
  );
}
