import { createFileRoute, Link } from "@tanstack/react-router";
import React, { lazy, Suspense, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { ArrowLeft, Pin, PinOff, Loader2, Search, X, ChevronDown, Clock, Play, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  CEFR_LEVELS,
  type CefrLevel,
  type LearnerProfile,
  type LearnerWeakPoint,
} from "@/integrations/supabase/learner-profile.types";
import { WeakPointsPanel } from "@/components/fluency/WeakPointsPanel";

// Dynamic route-level code splitting for Recharts
const LazyTrendChart = lazy(() =>
  import("recharts").then((mod) => ({
    default: function TrendChart({ trend }: { trend: Array<{ week: string; fluency: number; confidence: number; hesitation: number }> }) {
      return (
        <mod.ResponsiveContainer width="100%" height="100%">
          <mod.LineChart data={trend} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
            <mod.CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <mod.XAxis dataKey="week" tick={{ fill: "rgba(255,255,255,0.5)", fontSize: 11 }} />
            <mod.YAxis domain={[1, 5]} tick={{ fill: "rgba(255,255,255,0.5)", fontSize: 11 }} />
            <mod.Tooltip
              contentStyle={{
                background: "rgba(15,15,20,0.95)",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: 8,
                fontSize: 12,
              }}
            />
            <mod.Legend wrapperStyle={{ fontSize: 12 }} />
            <mod.Line
              type="monotone"
              dataKey="fluency"
              name="Fluency"
              stroke="#dc2626"
              strokeWidth={2}
              dot={false}
            />
            <mod.Line
              type="monotone"
              dataKey="confidence"
              name="Confidence"
              stroke="#eab308"
              strokeWidth={2}
              dot={false}
            />
            <mod.Line
              type="monotone"
              dataKey="hesitation"
              name="Hesitations"
              stroke="#94a3b8"
              strokeWidth={2}
              dot={false}
            />
          </mod.LineChart>
        </mod.ResponsiveContainer>
      );
    },
  })),
);

export const Route = createFileRoute("/_authenticated/fluency/journal")({
  head: () => ({ meta: [
    { title: "Fluency Journal | Vocab to Anki" },
    { name: "description", content: "Browse your speaking sessions, replay Retell recordings, and review your fluency progress." },
    { property: "og:title", content: "Fluency Journal | Vocab to Anki" },
    { property: "og:description", content: "Your speaking recordings, Retell sessions, and fluency progress in one journal." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: FluencyJournal,
});

type Row = {
  id: string;
  session_id: string | null;
  exercise_type: string;
  prompt_text: string;
  week_theme: string;
  storage_path: string | null;
  duration_seconds: number;
  fluency_rating: number | null;
  confidence_rating: number | null;
  hesitation_rating: number | null;
  comprehension_score: string | null;
  pinned: boolean;
  created_at: string;
};

// ---------- Learner Profile queries (same pattern as fluency.index.tsx) ----------

function useLearnerProfileReadOnly() {
  return useQuery({
    queryKey: ["learner-profile"],
    queryFn: async (): Promise<LearnerProfile | null> => {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return null;

        const { data, error } = await (supabase as unknown as {
          from: (t: string) => {
            select: (c: string) => {
              eq: (col: string, val: string) => {
                maybeSingle: () => Promise<{ data: LearnerProfile | null; error: unknown }>;
              };
            };
          };
        })
          .from("learner_profile")
          .select("*")
          .eq("user_id", user.id)
          .maybeSingle();

        if (error) return null;
        return (data as LearnerProfile | null) ?? null;
      } catch {
        return null;
      }
    },
    staleTime: 30_000,
  });
}

function useWeakPointsReadOnly() {
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: ["learner-weak-points"],
    queryFn: async (): Promise<LearnerWeakPoint[]> => {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return [];

        const { data, error } = await (supabase as unknown as {
          from: (t: string) => {
            select: (c: string) => {
              eq: (col: string, val: string) => {
                eq: (col: string, val: boolean) => {
                  order: (col: string, opts: Record<string, boolean>) => {
                    limit: (n: number) => Promise<{ data: LearnerWeakPoint[] | null; error: unknown }>;
                  };
                };
              };
            };
          };
        })
          .from("learner_weak_points")
          .select("*")
          .eq("user_id", user.id)
          .eq("resolved", false)
          .order("occurrences", { ascending: false })
          .limit(20);

        if (error) return [];
        return (data as LearnerWeakPoint[] | null) ?? [];
      } catch {
        return [];
      }
    },
    staleTime: 20_000,
  });


  const resolveWeakPoint = async (id: string) => {
    await (supabase as unknown as {
      from: (t: string) => {
        update: (vals: Record<string, unknown>) => {
          eq: (col: string, val: string) => Promise<{ error: unknown }>;
        };
      };
    })
      .from("learner_weak_points")
      .update({ resolved: true })
      .eq("id", id);

    qc.invalidateQueries({ queryKey: ["learner-weak-points"] });
  };

  return { weakPoints: query.data ?? [], resolveWeakPoint, isLoading: query.isLoading };
}

// ---------- Main journal component ----------

function FluencyJournal() {
  const qc = useQueryClient();
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [search, setSearch] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const { data: profile, isLoading: profileLoading } = useLearnerProfileReadOnly();
  const { weakPoints, resolveWeakPoint } = useWeakPointsReadOnly();

  const { data: rows = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["fluency-journal", typeFilter, from, to],
    queryFn: async () => {
      let q = supabase
        .from("fluency_recordings")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(500);
      if (typeFilter !== "all") q = q.eq("exercise_type", typeFilter);
      if (from) q = q.gte("created_at", new Date(from).toISOString());
      if (to) {
        const end = new Date(to);
        end.setDate(end.getDate() + 1);
        q = q.lt("created_at", end.toISOString());
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data as Row[]) ?? [];
    },
  });

  const visibleRows = useMemo(() => rows.filter((r) =>
    (!pinnedOnly || r.pinned) &&
    `${r.prompt_text} ${r.week_theme} ${labelType(r.exercise_type)}`.toLowerCase().includes(search.trim().toLowerCase()),
  ), [rows, search, pinnedOnly]);
  const grouped = useMemo(() => groupByDay(visibleRows), [visibleRows]);
  const trend = useMemo(() => buildWeeklyTrend(rows), [rows]);

  async function togglePin(r: Row) {
    const next = !r.pinned;
    const queryKey = ["fluency-journal", typeFilter, from, to];
    // Optimistic cache update
    qc.setQueryData<Row[]>(queryKey, (old) =>
      (old ?? []).map((item) => (item.id === r.id ? { ...item, pinned: next } : item)),
    );
    const { error } = await supabase
      .from("fluency_recordings")
      .update({ pinned: next })
      .eq("id", r.id);
    if (error) {
      toast.error(error.message);
      qc.invalidateQueries({ queryKey: ["fluency-journal"] });
    }
  }

  // Derive a simple level history note
  const levelHistory = useMemo(() => {
    if (!profile) return null;
    const created = new Date(profile.created_at);
    const updated = profile.level_updated_at ? new Date(profile.level_updated_at) : new Date(profile.created_at);
    const diffDays = Math.round((updated.getTime() - created.getTime()) / 86_400_000);
    if (diffDays < 2) return null; // level was never changed
    return {
      updatedAt: updated.toLocaleDateString("en-US", {
        day: "numeric",
        month: "long",
        year: "numeric",
      }),
      level: profile.current_level,
    };
  }, [profile]);

  const hasWeakPoints = weakPoints.length > 0;

  const resetFilters = () => { setTypeFilter("all"); setFrom(""); setTo(""); setSearch(""); setPinnedOnly(false); };
  const hasFilters = typeFilter !== "all" || from || to || search || pinnedOnly;

  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-in fade-in duration-300">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <p className="label-mono text-[color:var(--color-gold)]">Fluency Coach</p>
          <h1 className="text-3xl font-bold mt-1">Fluency Journal</h1>
        </div>
        <Button asChild variant="outline"><Link to="/fluency"><ArrowLeft size={16} /> Back to practice</Link></Button>
      </div>

      <section className="space-y-4" aria-label="Session journal">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Your sessions <span className="text-sm font-normal text-muted-foreground">({visibleRows.length})</span></h2>
          <Button variant={pinnedOnly ? "secondary" : "ghost"} size="sm" aria-pressed={pinnedOnly} onClick={() => setPinnedOnly(!pinnedOnly)}><Pin size={14} /> Pinned</Button>
        </div>
        <div role="group" aria-label="Exercise type" className="flex flex-wrap gap-2">
          {[
            ["all", "All sessions"], ["retell", "Retell"], ["free_talk", "Free Talk"],
            ["chunk_repeat", "Chunk Repeat"], ["dialogue", "Dialogue"], ["listening", "Listening"],
          ].map(([value, label]) => (
            <Button key={value} size="sm" variant={typeFilter === value ? "secondary" : "outline"} aria-pressed={typeFilter === value} onClick={() => setTypeFilter(value)}>{label}</Button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="relative min-w-0 w-full sm:flex-1 sm:min-w-48">
            <Search className="absolute left-3 top-2.5 text-muted-foreground" size={16} />
            <Input aria-label="Search sessions" placeholder="Search topic or prompt…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
          <div className="min-w-0 flex-1 sm:flex-none"><label htmlFor="journal-from" className="block mb-1 text-xs text-muted-foreground">From</label><Input id="journal-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="min-w-0 flex-1 sm:flex-none"><label htmlFor="journal-to" className="block mb-1 text-xs text-muted-foreground">To</label><Input id="journal-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          {hasFilters && <Button variant="ghost" size="icon" title="Clear filters" aria-label="Clear filters" onClick={resetFilters}><X /></Button>}
        </div>
        {isLoading ? (
          <div role="status" className="flex items-center gap-2 py-10 text-muted-foreground"><Loader2 size={18} className="animate-spin" /> Loading sessions…</div>
        ) : isError ? (
          <div role="alert" className="py-8 space-y-3"><p>Could not load your sessions.</p><Button variant="outline" onClick={() => refetch()}>Try again</Button></div>
        ) : grouped.length === 0 ? (
          <div className="py-10 text-center space-y-3 border-y border-border">
            <BookOpen className="mx-auto text-muted-foreground" size={28} />
            <p className="text-muted-foreground">{hasFilters ? "No sessions match your filters." : "No sessions recorded yet."}</p>
            {hasFilters ? <Button variant="outline" onClick={resetFilters}>Clear filters</Button> : <Button asChild variant="outline"><Link to="/fluency">Start a session</Link></Button>}
          </div>
        ) : grouped.map(([day, list]) => (
          <div key={day} className="space-y-2">
            <h3 className="text-sm font-medium text-muted-foreground pt-2">{formatDay(day)} <span className="font-normal">· {list.length} {list.length === 1 ? "session" : "sessions"}</span></h3>
            <div className="grid gap-3">{list.map((r) => <RecordingCard key={r.id} row={r} onTogglePin={togglePin} />)}</div>
          </div>
        ))}
      </section>

      <details className="border-t border-border pt-4 group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-2 font-medium">Progress & learner profile <ChevronDown size={18} className="transition-transform group-open:rotate-180" /></summary>
        <div className="space-y-5 pt-4">
      {/* ---- Coach Profile Panel ---- */}
      <div className="glass-panel p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <p className="label-mono mb-2">Learner Profile</p>
            {profileLoading ? (
              <div className="flex items-center gap-2 text-muted-foreground text-sm">
                <Loader2 size={14} className="animate-spin" /> Loading…
              </div>
            ) : profile ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="label-mono text-xs text-muted-foreground">Current level:</span>
                  <span
                    className="px-3 py-0.5 rounded-full border border-[color:var(--color-crimson-glow)] bg-[color:var(--color-crimson)]/20 text-sm font-semibold"
                  >
                    {profile.current_level}
                  </span>
                  <span className="label-mono text-xs text-muted-foreground">
                    ({CEFR_LEVELS.indexOf(profile.current_level as CefrLevel) + 1} of{" "}
                    {CEFR_LEVELS.length})
                  </span>
                </div>
                {levelHistory && (
                  <p className="text-xs text-muted-foreground">
                    Level updated to {levelHistory.level} on {levelHistory.updatedAt}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                No profile yet — start a Fluency session to create one.
              </p>
            )}
          </div>
          {!hasWeakPoints && (
            <p className="text-xs text-muted-foreground italic self-end">
              No growth areas tracked yet.
            </p>
          )}
        </div>

        {hasWeakPoints && (
          <div>
            <p className="label-mono text-xs mb-3">Growth Areas</p>
            <WeakPointsPanel
              weakPoints={weakPoints}
              onResolve={resolveWeakPoint}
              compact={false}
            />
          </div>
        )}
      </div>

      {/* ---- Trend Chart ---- */}
      <div className="glass-panel p-5">
        <p className="label-mono mb-3">3-Month Trend (weekly averages)</p>
        {trend.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Not enough data yet. Record a few sessions to see your progress.
          </p>
        ) : (
          <div className="h-64 -mx-2">
            <Suspense
              fallback={
                <div className="h-full w-full rounded-xl bg-white/[0.04] border border-white/[0.05] animate-pulse flex items-center justify-center text-xs text-neutral-500">
                  Loading trend chart…
                </div>
              }
            >
              <LazyTrendChart trend={trend} />
            </Suspense>
          </div>
        )}
      </div>

      {/* ---- Filters ---- */}
      <div className="glass-panel-soft p-4 rounded-xl flex flex-wrap gap-3 items-end">
        <div>
          <label className="label-mono block mb-1">Type</label>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="bg-black/40 border border-[color:var(--color-border)] rounded-lg px-3 py-2 text-sm"
          >
            <option value="all">All</option>
            <option value="free_talk">Free Talk</option>
            <option value="chunk_repeat">Chunk Repeat</option>
            <option value="dialogue">Dialogue</option>
            <option value="listening">🎧 Listening Challenge</option>
            <option value="retell">🔁 Retell</option>
          </select>
        </div>
        <div>
          <label className="label-mono block mb-1">From</label>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="bg-black/40 border border-[color:var(--color-border)] rounded-lg px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="label-mono block mb-1">To</label>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="bg-black/40 border border-[color:var(--color-border)] rounded-lg px-3 py-2 text-sm"
          />
        </div>
      </div>

      {/* ---- Pinned ---- */}
      {pinned.length > 0 && (
        <section className="space-y-3">
          <h2 className="label-mono text-[color:var(--color-gold)]">📌 Pinned</h2>
          <div className="grid gap-3">
            {pinned.map((r) => (
              <RecordingCard key={r.id} row={r} onTogglePin={togglePin} />
            ))}
          </div>
        </section>
      )}

      {/* ---- All recordings ---- */}
      <section className="space-y-4">
        {grouped.length === 0 ? (
          <div className="glass-panel p-8 text-center text-muted-foreground">
            No recordings found for these filters.
          </div>
        ) : (
          grouped.map(([day, list]) => (
            <div key={day} className="space-y-2">
              <h3 className="label-mono">{formatDay(day)}</h3>
              <div className="grid gap-3">
                {list.map((r) => (
                  <RecordingCard key={r.id} row={r} onTogglePin={togglePin} />
                ))}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

function RecordingCard({ row, onTogglePin }: { row: Row; onTogglePin: (r: Row) => void }) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function loadAudio() {
    if (!row.storage_path || audioUrl) return;
    setLoading(true);
    const { data, error } = await supabase.storage
      .from("fluency-recordings")
      .createSignedUrl(row.storage_path, 3600);
    setLoading(false);
    if (error) return toast.error(error.message);
    setAudioUrl(data.signedUrl);
  }

  const expired = !row.storage_path;

  return (
    <div className="glass-panel p-4 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="label-mono text-[color:var(--color-gold)]">
              {labelType(row.exercise_type)}
            </span>
            {row.week_theme && (
              <span className="label-mono text-muted-foreground">· {row.week_theme}</span>
            )}
          </div>
          <p className="text-sm mt-1 line-clamp-2">{row.prompt_text}</p>
        </div>
        <button
          onClick={() => onTogglePin(row)}
          className={`p-2 rounded-lg transition ${
            row.pinned
              ? "text-[color:var(--color-gold)] hover:bg-white/5"
              : "text-muted-foreground hover:text-foreground hover:bg-white/5"
          }`}
          title={row.pinned ? "Unpin" : "Pin"}
        >
          {row.pinned ? <Pin size={16} /> : <PinOff size={16} />}
        </button>
      </div>

      {row.exercise_type === "listening" ? (
        <div className="pt-1">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[color:var(--color-gold)]/10 border border-[color:var(--color-gold)]/30 text-xs font-semibold text-[color:var(--color-gold)]">
            Comprehension Score: {row.comprehension_score ?? "Completed"}
          </span>
        </div>
      ) : (
        <>
          {expired ? (
            <p className="text-xs text-muted-foreground italic">Recording expired (90 days)</p>
          ) : audioUrl ? (
            <audio src={audioUrl} controls className="w-full h-9" />
          ) : (
            <button
              onClick={loadAudio}
              disabled={loading}
              className="text-xs rounded-lg px-3 py-1.5 border border-[color:var(--color-border)] hover:bg-white/5"
            >
              {loading ? "Loading..." : "▶ Listen"}
            </button>
          )}

          <div className="flex gap-2 flex-wrap pt-1">
            <RatingBar label="Fluency" value={row.fluency_rating} color="#dc2626" />
            <RatingBar label="Confidence" value={row.confidence_rating} color="#eab308" />
            <RatingBar label="Hesitations" value={row.hesitation_rating} color="#94a3b8" />
          </div>
        </>
      )}
    </div>
  );
}

function RatingBar({
  label,
  value,
  color,
}: {
  label: string;
  value: number | null;
  color: string;
}) {
  const pct = value ? (value / 5) * 100 : 0;
  return (
    <div className="flex-1 min-w-[100px]">
      <div className="flex justify-between items-center text-[10px] uppercase tracking-wider text-muted-foreground mb-0.5">
        <span>{label}</span>
        <span>{value ?? "–"}/5</span>
      </div>
      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div className="h-full transition-all" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

function labelType(t: string) {
  if (t === "retell") return "🔁 Retell";
  if (t === "listening") return "🎧 Listening Challenge";
  return t === "free_talk" ? "Free Talk" : t === "chunk_repeat" ? "Chunk Repeat" : "Dialogue";
}

function groupByDay(rows: Row[]): [string, Row[]][] {
  const map = new Map<string, Row[]>();
  for (const r of rows) {
    const d = new Date(r.created_at);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate(),
    ).padStart(2, "0")}`;
    if (!map.has(day)) map.set(day, []);
    map.get(day)!.push(r);
  }
  return Array.from(map.entries());
}

function formatDay(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("en-US", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function buildWeeklyTrend(rows: Row[]) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90);
  const filtered = rows.filter((r) => new Date(r.created_at) >= cutoff);
  const buckets = new Map<string, { f: number; c: number; h: number; n: number; ts: number }>();
  for (const r of filtered) {
    const d = new Date(r.created_at);
    const key = weekKey(d);
    const b = buckets.get(key) ?? { f: 0, c: 0, h: 0, n: 0, ts: d.getTime() };
    if (r.fluency_rating != null) b.f += r.fluency_rating;
    if (r.confidence_rating != null) b.c += r.confidence_rating;
    if (r.hesitation_rating != null) b.h += r.hesitation_rating;
    b.n += 1;
    buckets.set(key, b);
  }
  return Array.from(buckets.entries())
    .map(([week, b]) => ({
      week,
      ts: b.ts,
      fluency: b.n ? +(b.f / b.n).toFixed(2) : 0,
      confidence: b.n ? +(b.c / b.n).toFixed(2) : 0,
      hesitation: b.n ? +(b.h / b.n).toFixed(2) : 0,
    }))
    .sort((a, b) => a.ts - b.ts);
}

function weekKey(d: Date) {
  const monday = new Date(d);
  const day = monday.getDay() || 7;
  monday.setDate(monday.getDate() - day + 1);
  return monday.toLocaleDateString("en-US", { day: "2-digit", month: "2-digit" });
}
