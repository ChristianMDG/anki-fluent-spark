import { createFileRoute } from "@tanstack/react-router";
import { ensureModuleStatuses, ModuleCard, PRACTICE_MODULES } from "@/components/ModuleCard";

export const Route = createFileRoute("/_authenticated/practice")({
  loader: async ({ context }) => {
    await ensureModuleStatuses(context.queryClient);
  },
  component: PracticePage,
});

function PracticePage() {
  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <header className="glass-panel p-4 sm:p-5 border-l-4 border-l-[var(--color-crimson)] bg-black/40 rounded-2xl">
        <p className="label-mono text-[color:var(--color-gold)]">Practice</p>
        <h1 className="font-audiowide text-2xl sm:text-3xl font-black uppercase tracking-tight mt-1">
          Training Hub<span className="text-[var(--color-crimson)]">.</span>
        </h1>
        <p className="text-xs text-muted-foreground mt-2">
          Five focused modules, each with one live status line. Pick up where you left off.
        </p>
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {PRACTICE_MODULES.map((module) => (
          <ModuleCard key={module.id} module={module} />
        ))}
      </div>
    </div>
  );
}
