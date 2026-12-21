import {
  Link,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  Download,
  Home,
  Library,
  LogOut,
  Mic,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Video,
  Volume2,
} from "lucide-react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { downloadTsv } from "@/lib/tsv-export";
import { toast } from "sonner";
import { VideoPlayerProvider } from "@/lib/video-player-context";
import { QuickAddProvider, useQuickAdd } from "@/lib/quick-add-context";
import { PRACTICE_MODULES } from "@/components/ModuleCard";
import { fetchDueCount, QUERY_FRESHNESS } from "@/lib/queries";
import { afterPaint, perfMark, perfMeasure } from "@/lib/perf";

const LazyCommandPalette = lazy(() =>
  import("@/components/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const LazyQuickAddHost = lazy(() =>
  import("@/components/QuickAddHost").then((m) => ({ default: m.QuickAddHost })),
);

const PRIMARY_NAV = [
  { to: "/home", label: "Home", icon: Home },
  { to: "/library", label: "Library", icon: Library },
  { to: "/review", label: "Review", icon: RotateCcw },
] as const;

const PRACTICE_PATHS = [
  "/practice",
  "/shadowing",
  "/fluency",
  "/grammar",
  "/pronunciation",
  "/reading",
];

const MODULE_ICONS: Record<string, typeof Home> = {
  shadowing: Video,
  fluency: Mic,
  grammar: Pencil,
  reading: BookOpen,
  pronunciation: Volume2,
};

function isPracticePath(pathname: string): boolean {
  return PRACTICE_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <QuickAddProvider>
      <VideoPlayerProvider>
        <ShellInner>{children}</ShellInner>
      </VideoPlayerProvider>
    </QuickAddProvider>
  );
}

function ShellInner({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const router = useRouter();
  const qc = useQueryClient();
  const { open: quickAddOpen, openQuickAdd } = useQuickAdd();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteLoaded, setPaletteLoaded] = useState(false);
  const [quickAddLoaded, setQuickAddLoaded] = useState(false);

  const { data: pending = 0 } = useQuery({
    queryKey: ["cards", "pending-count"],
    queryFn: async () => {
      const { count } = await supabase
        .from("cards")
        .select("id", { count: "exact", head: true })
        .eq("exported", false);
      return count ?? 0;
    },
    staleTime: 5000,
  });

  // Live due count for the Review badge and command palette.
  const { data: dueCount = 0 } = useQuery({
    queryKey: ["cards", "due-count"],
    queryFn: fetchDueCount,
    staleTime: QUERY_FRESHNESS.dueCount,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (paletteOpen) setPaletteLoaded(true);
  }, [paletteOpen]);

  useEffect(() => {
    if (quickAddOpen) setQuickAddLoaded(true);
  }, [quickAddOpen]);

  // Dev-only perf: measure route transitions from navigation start to paint.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    let startMark: string | null = null;
    let target = "";
    let origin = "";
    const unsubBefore = router.subscribe("onBeforeNavigate", (ev) => {
      if (!ev.pathChanged) return;
      target = ev.toLocation.pathname;
      origin = ev.fromLocation?.pathname ?? "";
      startMark = `route:${target}:start`;
      perfMark(startMark);
    });
    const unsubRendered = router.subscribe("onRendered", (ev) => {
      if (!ev.pathChanged || !startMark) return;
      const mark = startMark;
      const dest = target;
      const from = origin;
      startMark = null;
      afterPaint(() => perfMeasure(`route:${dest}`, mark, `${from} → ${dest}`));
    });
    return () => {
      unsubBefore();
      unsubRendered();
    };
  }, [router]);

  // Global `n` shortcut for quick add (ignored while typing / in dialogs).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() !== "n") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      e.preventDefault();
      openQuickAdd();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openQuickAdd]);

  const isMac = useMemo(
    () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform),
    [],
  );

  const activeModule = PRACTICE_MODULES.find(
    (m) => pathname === m.to || pathname.startsWith(m.to + "/"),
  );
  const currentTitle = activeModule
    ? activeModule.title
    : pathname === "/practice" || isPracticePath(pathname)
      ? "Practice"
      : (PRIMARY_NAV.find((n) => pathname === n.to || pathname.startsWith(n.to + "/"))?.label ??
        "System");

  async function handleExport() {
    // Page through the queue: PostgREST caps a response at 1000 rows, so a
    // single unbounded select silently exported only the first 1000 cards.
    const PAGE_SIZE = 500;
    const rows: Tables<"cards">[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from("cards")
        .select("*")
        .eq("exported", false)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) return toast.error(error.message);
      const page = data ?? [];
      rows.push(...page);
      if (page.length < PAGE_SIZE) break;
    }
    if (rows.length === 0) return toast.info("No cards to export");
    downloadTsv(
      rows.map((c) => ({
        word: c.word,
        ipa: c.ipa ?? "",
        pos: c.pos ?? "",
        level: c.level ?? "",
        definition: c.definition ?? "",
        french: c.french ?? "",
        grammar: c.grammar ?? "",
        examples: c.examples ?? "",
        cloze: c.cloze ?? "",
        speaking_q1: c.speaking_q1 ?? "",
        speaking_a1: c.speaking_a1 ?? "",
        speaking_q2: c.speaking_q2 ?? "",
        speaking_a2: c.speaking_a2 ?? "",
      })),
    );
    const ids = rows.map((c) => c.id);
    // Chunk the update: a single `.in()` with thousands of UUIDs overflows the
    // request URL.
    let markError: { message: string } | null = null;
    for (let i = 0; i < ids.length && !markError; i += 200) {
      const { error } = await supabase
        .from("cards")
        .update({ exported: true })
        .in("id", ids.slice(i, i + 200));
      if (error) markError = error;
    }
    qc.invalidateQueries({ queryKey: ["cards"] });
    if (markError) {
      return toast.error(
        `File downloaded, but the export queue was not updated: ${markError.message}`,
      );
    }
    toast.success(`${rows.length} card(s) exported`);
  }

  async function handleSignOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  return (
    <>
      {/* Viewport locked to h-screen to handle inner scrolling without horizontal leaks */}
      <div className="min-h-screen md:h-screen flex flex-col md:grid md:grid-cols-[240px_1fr] bg-[#050101] text-white selection:bg-[var(--color-crimson)] selection:text-white select-none overflow-hidden">
        {/* INJECTED STYLE: Audiowide Import & Sidebar HUD Enhancements */}
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Audiowide&display=swap');
          
          .font-audiowide {
            font-family: 'Audiowide', sans-serif;
          }
          @keyframes borderPulse {
            0%, 100% { border-color: rgba(237, 28, 36, 0.12); }
            50% { border-color: rgba(237, 28, 36, 0.4); }
          }
          .hud-pulse-border {
            animation: borderPulse 4s infinite ease-in-out;
          }
        `}</style>

        {/* SIDEBAR: Absolute layout anchor on Desktop */}
        <aside className="hidden md:flex md:flex-col md:w-[240px] h-screen bg-black/40 backdrop-blur-md border-r border-[var(--color-border)]/40 p-4 gap-1.5 z-30 hud-pulse-border shrink-0 box-border">
          {/* Organization Logo Header */}
          <div className="mb-6 px-2 border-b border-white/5 pb-4">
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full bg-[var(--color-crimson)] shadow-[0_0_6px_var(--color-crimson)]" />
              <p className="font-audiowide text-[10px] tracking-[0.25em] text-[var(--color-gold)] uppercase">
                Akatsuki
              </p>
            </div>
            <p className="font-audiowide text-base font-black tracking-wider mt-0.5 text-white uppercase">
              <span className="text-[var(--color-crimson)]"> I-</span>Speak
            </p>
          </div>

          {/* Navigation Links */}
          <div className="space-y-1 flex-1 overflow-y-auto pr-1 scrollbar-none">
            {PRIMARY_NAV.map((n) => {
              const Icon = n.icon;
              const active = pathname === n.to || pathname.startsWith(n.to + "/");
              return (
                <Link
                  key={n.to}
                  to={n.to}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-xl font-audiowide text-[11px] uppercase tracking-wider transition-all duration-300 relative overflow-hidden border group ${
                    active
                      ? "bg-[var(--color-crimson)]/15 text-white border-[var(--color-crimson)]/50 shadow-[0_0_15px_rgba(237,28,36,0.15)] translate-x-1"
                      : "text-neutral-400 border-transparent hover:text-white hover:bg-white/5 hover:translate-x-1"
                  }`}
                >
                  <Icon
                    size={16}
                    className={`transition-transform duration-300 group-hover:scale-110 ${
                      active
                        ? "text-[var(--color-crimson)]"
                        : "text-neutral-400 group-hover:text-white"
                    }`}
                  />
                  {n.label}
                  {n.to === "/review" && dueCount > 0 && (
                    <span className="ml-auto text-[9px] font-mono px-1.5 py-0.5 rounded-full bg-[var(--color-crimson)]/25 text-[var(--color-gold)] border border-[var(--color-crimson)]/40">
                      {dueCount > 99 ? "99+" : dueCount}
                    </span>
                  )}
                </Link>
              );
            })}

            {/* Practice group: five modules directly in the sidebar */}
            <div className="pt-3 mt-3 border-t border-white/5 space-y-1">
              <Link
                to="/practice"
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl font-audiowide text-[11px] uppercase tracking-wider transition-all duration-300 border group ${
                  pathname === "/practice"
                    ? "bg-[var(--color-crimson)]/15 text-white border-[var(--color-crimson)]/50 translate-x-1"
                    : isPracticePath(pathname)
                      ? "text-white border-[var(--color-crimson)]/30 bg-[var(--color-crimson)]/5"
                      : "text-neutral-400 border-transparent hover:text-white hover:bg-white/5 hover:translate-x-1"
                }`}
              >
                <Sparkles
                  size={16}
                  className={
                    isPracticePath(pathname)
                      ? "text-[var(--color-crimson)]"
                      : "text-neutral-400 group-hover:text-white"
                  }
                />
                Practice
              </Link>
              <div className="space-y-0.5 pl-3">
                {PRACTICE_MODULES.map((m) => {
                  const Icon = MODULE_ICONS[m.id] ?? Sparkles;
                  const active = pathname === m.to || pathname.startsWith(m.to + "/");
                  return (
                    <Link
                      key={m.id}
                      to={m.to}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-[10px] font-audiowide uppercase tracking-wider transition-colors border ${
                        active
                          ? "text-[var(--color-gold)] border-[var(--color-gold)]/30 bg-[var(--color-gold)]/10"
                          : "text-neutral-500 border-transparent hover:text-white hover:bg-white/5"
                      }`}
                    >
                      <Icon size={13} />
                      {m.title}
                    </Link>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Sign Out Base Anchor */}
          <div className="mt-auto pt-4 border-t border-[var(--color-border)]/30">
            <button
              onClick={handleSignOut}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl font-audiowide text-[11px] uppercase tracking-wider text-neutral-500 hover:text-[var(--color-crimson)] w-full transition-colors duration-300 group"
            >
              <LogOut size={15} className="transition-transform group-hover:-translate-x-0.5" />
              Sign Out
            </button>
          </div>
        </aside>

        {/* MAIN BODY WRAPPER: Handles viewport routing and context separation */}
        <div className="flex-1 flex flex-col min-w-0 h-screen relative z-10 overflow-hidden">
          {/* HEADER: Top Operational Control Room (Locked to top on all devices) */}
          <header className="sticky top-0 z-20 backdrop-blur-xl bg-black/50 border-b border-[var(--color-border)]/40 shadow-lg w-full shrink-0">
            <div className="flex items-center justify-between gap-2 md:gap-3 px-4 md:px-8 py-3.5">
              {/* Mobile Title */}
              <div className="md:hidden font-audiowide text-sm font-black uppercase tracking-wider truncate">
                Vocab <span className="text-[var(--color-crimson)]">to</span> Anki
              </div>

              {/* Desktop Current Active Route Section Title */}
              <div className="hidden md:block font-audiowide text-xs tracking-[0.2em] text-[var(--color-gold)] uppercase truncate">
                // {currentTitle}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {/* Desktop quick add (+) */}
                <button
                  type="button"
                  onClick={openQuickAdd}
                  aria-label="Quick add word"
                  title="Quick add word (n)"
                  className="hidden md:flex items-center gap-1.5 rounded-xl px-3 py-2 border border-[var(--color-border)]/50 bg-white/5 hover:bg-white/10 text-xs text-neutral-200 hover:text-white transition-colors"
                >
                  <Plus size={14} className="text-[var(--color-crimson)]" />
                  <span className="font-audiowide text-[10px] uppercase tracking-wider">Add word</span>
                </button>

                {/* Command palette trigger */}
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  aria-label="Open command palette"
                  title="Command palette (Ctrl/Cmd+K)"
                  className="flex items-center gap-1.5 rounded-xl px-2.5 py-2 border border-[var(--color-border)]/50 bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white transition-colors"
                >
                  <Search size={14} />
                  <span className="hidden lg:inline text-[10px] font-mono text-neutral-400">
                    {isMac ? "⌘K" : "Ctrl K"}
                  </span>
                </button>

                {/* Data Extraction / Export Core Action */}
                <button
                  onClick={handleExport}
                  className="btn-crimson font-audiowide text-[11px] tracking-widest uppercase flex items-center gap-2 md:gap-2.5 rounded-xl px-3 md:px-4 py-2 shadow-[0_4px_20px_rgba(237,28,36,0.2)] hover:shadow-[0_4px_25px_rgba(237,28,36,0.4)] transition-all duration-300"
                >
                  <Download size={14} />
                  <span className="hidden sm:inline">Export Intel</span>
                  <span className="rounded-md bg-black/50 border border-white/10 px-1.5 py-0.5 text-[9px] font-mono text-[var(--color-gold)]">
                    {pending}
                  </span>
                </button>
              </div>
            </div>
          </header>

          {/* VIEWPORT CONTROLLER MAIN CONTENT: Handles isolated vertical scrolling */}
          <main className="flex-1 overflow-y-auto px-4 md:px-8 py-6 pb-28 md:pb-8 w-full box-border custom-scrollbar">
            <div key={pathname} className="route-fade min-h-full">
              {children}
            </div>
          </main>
        </div>

        {/* NAVIGATION: Mobile Bottom Navigation Strip — 5 fixed slots, no overflow at 360px */}
        <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-black/80 backdrop-blur-xl border-t border-[var(--color-border)]/40 grid grid-cols-5 items-end gap-0.5 pt-1.5 px-1 pb-[calc(env(safe-area-inset-bottom)+6px)] shadow-[0_-10px_35px_rgba(0,0,0,0.9)] w-full">
          {PRIMARY_NAV.slice(0, 2).map((n) => {
            const Icon = n.icon;
            const active = pathname === n.to || pathname.startsWith(n.to + "/");
            return (
              <Link
                key={n.to}
                to={n.to}
                className={`flex min-w-0 flex-col items-center justify-center gap-1 px-1 py-1.5 rounded-xl transition-all duration-200 active:scale-95 ${
                  active ? "text-[var(--color-gold)]" : "text-neutral-500"
                }`}
              >
                <Icon size={18} className={active ? "drop-shadow-[0_0_5px_rgba(255,184,0,0.4)]" : ""} />
                <span className="font-audiowide text-[8px] tracking-wide uppercase whitespace-nowrap">
                  {n.label}
                </span>
              </Link>
            );
          })}

          {/* Center quick add (+) */}
          <div className="flex min-w-0 items-center justify-center">
            <button
              type="button"
              onClick={openQuickAdd}
              aria-label="Quick add word"
              title="Quick add word (n)"
              className="btn-crimson -mt-5 w-12 h-12 rounded-full flex items-center justify-center shadow-[0_4px_20px_rgba(237,28,36,0.45)] active:scale-95 transition-transform"
            >
              <Plus size={22} />
            </button>
          </div>

          {/* Practice hub (active for all practice module routes) */}
          <Link
            to="/practice"
            className={`flex min-w-0 flex-col items-center justify-center gap-1 px-1 py-1.5 rounded-xl transition-all duration-200 active:scale-95 ${
              isPracticePath(pathname) ? "text-[var(--color-gold)]" : "text-neutral-500"
            }`}
          >
            <Sparkles
              size={18}
              className={isPracticePath(pathname) ? "drop-shadow-[0_0_5px_rgba(255,184,0,0.4)]" : ""}
            />
            <span className="font-audiowide text-[8px] tracking-wide uppercase whitespace-nowrap">
              Practice
            </span>
          </Link>

          {/* Review with due badge */}
          <Link
            to="/review"
            className={`relative flex min-w-0 flex-col items-center justify-center gap-1 px-1 py-1.5 rounded-xl transition-all duration-200 active:scale-95 ${
              pathname === "/review" || pathname.startsWith("/review/")
                ? "text-[var(--color-gold)]"
                : "text-neutral-500"
            }`}
          >
            <span className="relative">
              <RotateCcw
                size={18}
                className={
                  pathname === "/review" || pathname.startsWith("/review/")
                    ? "drop-shadow-[0_0_5px_rgba(255,184,0,0.4)]"
                    : ""
                }
              />
              {dueCount > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[15px] h-[15px] px-0.5 rounded-full bg-[var(--color-crimson)] text-white text-[8px] font-mono flex items-center justify-center leading-none">
                  {dueCount > 99 ? "99+" : dueCount}
                </span>
              )}
            </span>
            <span className="font-audiowide text-[8px] tracking-wide uppercase whitespace-nowrap">
              Review
            </span>
          </Link>
        </nav>
      </div>

      {paletteLoaded && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            dueCount={dueCount}
            onAddWord={openQuickAdd}
          />
        </Suspense>
      )}

      {quickAddLoaded && (
        <Suspense fallback={null}>
          <LazyQuickAddHost />
        </Suspense>
      )}
    </>
  );
}
