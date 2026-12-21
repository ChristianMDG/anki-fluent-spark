import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export interface ReadingSource {
  id: number;
  title: string;
}

interface QuickAddContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  openQuickAdd: () => void;
  readingSource: ReadingSource | null;
  setReadingSource: (source: ReadingSource | null) => void;
}

const QuickAddContext = createContext<QuickAddContextValue | null>(null);

export function QuickAddProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [readingSource, setReadingSource] = useState<ReadingSource | null>(null);

  const openQuickAdd = useCallback(() => setOpen(true), []);

  const value = useMemo<QuickAddContextValue>(
    () => ({
      open,
      setOpen,
      openQuickAdd,
      readingSource,
      setReadingSource,
    }),
    [open, openQuickAdd, readingSource],
  );

  return <QuickAddContext.Provider value={value}>{children}</QuickAddContext.Provider>;
}

export function useQuickAdd(): QuickAddContextValue {
  const ctx = useContext(QuickAddContext);
  if (!ctx) throw new Error("useQuickAdd must be used within QuickAddProvider");
  return ctx;
}
