import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { VocabCard, type CardRow } from "@/components/VocabCard";
import type { MasteryAssessment } from "@/lib/mastery";

const ROW_HEIGHT = 540;
const ROW_GAP = 16;

function getColumns(): number {
  if (typeof window === "undefined") return 1;
  if (window.innerWidth >= 1280) return 3;
  if (window.innerWidth >= 768) return 2;
  return 1;
}

/**
 * Virtualized card grid. Renders only the rows intersecting the AppShell
 * <main> scroll viewport, so a 3,000-card Library mounts ~2-3 rows of cards
 * instead of thousands of VocabCard instances. Used per accordion section so
 * grouped lists keep their existing collapse/expand behaviour.
 */
export function VirtualCardGrid({
  cards,
  onDelete,
  layoutTick = 0,
  masteryByCardId,
  onPractice,
}: {
  cards: CardRow[];
  onDelete: (id: string) => void | Promise<void>;
  layoutTick?: number;
  masteryByCardId?: ReadonlyMap<string, MasteryAssessment> | null;
  onPractice?: (card: CardRow) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState<number>(getColumns);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const onResize = () => setColumns(getColumns());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const rows = useMemo(() => {
    const chunks: CardRow[][] = [];
    for (let i = 0; i < cards.length; i += columns) {
      chunks.push(cards.slice(i, i + columns));
    }
    return chunks;
  }, [cards, columns]);

  const getScrollElement = useCallback((): HTMLElement | null => {
    const el = containerRef.current;
    if (!el) return null;
    return el.closest("main") as HTMLElement | null;
  }, []);

  useLayoutEffect(() => {
    const el = containerRef.current;
    const scrollEl = el?.closest("main") as HTMLElement | null;
    if (!el || !scrollEl) return;
    const margin =
      el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
    setScrollMargin((prev) => (Math.abs(prev - margin) > 1 ? margin : prev));
  }, [cards, columns, layoutTick]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: () => ROW_HEIGHT + ROW_GAP,
    overscan: 2,
    scrollMargin,
  });

  if (cards.length === 0) return null;

  return (
    <div
      ref={containerRef}
      style={{
        height: virtualizer.getTotalSize(),
        position: "relative",
        width: "100%",
      }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const rowCards = rows[virtualRow.index];
        if (!rowCards) return null;
        return (
          <div
            key={virtualRow.key}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: ROW_HEIGHT,
              transform: `translateY(${virtualRow.start - scrollMargin}px)`,
              display: "grid",
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gap: "1rem",
            }}
          >
            {rowCards.map((card) => (
              <div key={card.id} className="h-full min-w-0">
                <VocabCard
                  card={card}
                  compact
                  onDelete={() => onDelete(card.id)}
                  assessment={masteryByCardId?.get(card.id) ?? null}
                  onPractice={onPractice}
                />
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
