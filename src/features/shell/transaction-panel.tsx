import { CheckIcon, Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react";
import {
  AnimatePresence,
  motion,
  useDragControls,
  useIsPresent,
  useReducedMotion,
} from "motion/react";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { NewBadge } from "@/components/new-badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useActiveConnection } from "@/lib/connections";
import { EASE_OUT, SPRING_PANEL } from "@/lib/ease";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { behindModal } from "@/lib/open-layers";
import { useCapabilities } from "@/lib/providers";
import { useSettingsStore } from "@/lib/settings";
import { dockIntent } from "@/lib/transaction-dock";
import { useTransactionStore } from "@/lib/transactions";
import { cn } from "@/lib/utils";
import { TransactionCard } from "./transaction-card";

function commitFrom(target: HTMLElement | null, panel: HTMLElement) {
  const card =
    target?.closest("[data-tx-id]") ??
    (panel.querySelectorAll("[data-tx-id]").length === 1
      ? panel.querySelector("[data-tx-id]")
      : null);
  const commit = card?.querySelector<HTMLButtonElement>("[data-tx-commit]:not(:disabled)");
  commit?.click();
  return !!commit;
}

export function TransactionPanel() {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const connection = useActiveConnection();
  const capabilities = useCapabilities(connection?.kind);
  const perTable = useSettingsStore((state) => state.transactionsPerTable);
  const transactions = useTransactionStore((s) => s.transactions);
  const setPanelOpen = useTransactionStore((s) => s.setPanelOpen);
  const expanded = useTransactionStore((s) => s.panelExpanded);
  const setExpanded = useTransactionStore((s) => s.setPanelExpanded);
  const docked = useTransactionStore((s) => s.panelDocked);
  const setDocked = useTransactionStore((s) => s.setPanelDocked);
  const dragControls = useDragControls();
  const dockBadge = useNewFeatureVisibility<HTMLDivElement>("query.transaction.dock");
  const [intent, setIntent] = useState<boolean | null>(null);
  const fullscreen = useNewFeatureVisibility<HTMLButtonElement>("query.transaction.fullscreen");
  const prevCount = useRef(transactions.length);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (prevCount.current > 0 && transactions.length === 0) setPanelOpen(false);
    prevCount.current = transactions.length;
  }, [transactions.length, setPanelOpen]);

  useEffect(() => {
    if (!present) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const panel = sectionRef.current;
      if (!panel || event.key !== "Enter" || event.shiftKey || event.altKey || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inPanel = !!target && panel.contains(target);
      const fromGrid =
        !target ||
        target === document.body ||
        (!!target.closest("[data-grid-scroll]") &&
          !target.closest("input, textarea, select, [contenteditable]"));
      if ((!inPanel && !fromGrid) || behindModal(panel)) return;
      if (!commitFrom(inPanel ? target : null, panel)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [present]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.repeat) return;
    if (event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, textarea, select, [contenteditable]")) return;
    if (!commitFrom(target, event.currentTarget)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (expanded || (event.target as HTMLElement).closest("button")) return;
    dragControls.start(event);
  };

  const floating = !docked && !expanded;
  const width = expanded ? "100%" : 380;

  function reserve() {
    sectionRef.current?.parentElement?.style.setProperty(
      "--tx-dock",
      present && docked && !expanded ? "380px" : "0px",
    );
  }

  useEffect(() => {
    if (!present || expanded || reduced) reserve();
  });
  const preview = intent !== null && intent !== docked;

  return (
    <>
      <AnimatePresence>
        {preview && (
          <motion.div
            key={intent ? "dock" : "float"}
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: EASE_OUT }}
            className={cn(
              "pointer-events-none absolute z-20 w-[380px] max-w-full bg-foreground/[0.06] ring-1 ring-foreground/10 ring-inset",
              intent ? "inset-y-0 right-0" : "top-2 right-2 bottom-2 rounded-xl",
            )}
          />
        )}
      </AnimatePresence>
      <motion.section
        initial={
          reduced ? { opacity: 0.8, width } : { opacity: 0.5, x: "100%", scale: 0.985, width }
        }
        animate={{ opacity: 1, x: "0%", scale: 1, width }}
        exit={
          reduced
            ? { opacity: 0 }
            : { opacity: 0, x: "100%", scale: 0.985, transition: { duration: 0.2, ease: EASE_OUT } }
        }
        transition={
          reduced
            ? { duration: 0.1 }
            : {
                type: "spring",
                stiffness: 360,
                damping: 34,
                mass: 0.9,
                layout: SPRING_PANEL,
                width: SPRING_PANEL,
              }
        }
        layout={!reduced}
        layoutDependency={docked}
        onAnimationComplete={reserve}
        onLayoutAnimationComplete={reserve}
        drag={!expanded && (docked ? "x" : true)}
        dragControls={dragControls}
        dragListener={false}
        dragSnapToOrigin
        dragMomentum={false}
        dragElastic={0.12}
        onDrag={(_, info) => {
          const next = dockIntent(docked, info.offset.x);
          if (next !== intent) setIntent(next);
        }}
        onDragEnd={(_, info) => {
          setIntent(null);
          const next = dockIntent(docked, info.offset.x);
          if (next !== docked) setDocked(next);
        }}
        style={{
          borderRadius: floating ? 12 : 0,
          boxShadow: docked && !expanded ? "none" : "0 24px 48px -12px rgb(0 0 0 / 0.25)",
        }}
        inert={!present}
        aria-hidden={!present}
        data-tour="tx-panel"
        aria-label="Transaktionen"
        ref={sectionRef}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={cn(
          "absolute z-30 flex max-w-full min-h-0 origin-right overflow-hidden bg-card outline-none will-change-transform",
          expanded
            ? "inset-y-0 right-0"
            : docked
              ? "inset-y-0 right-0"
              : "top-2 right-2 max-h-[calc(100%-1rem)] max-w-[calc(100%-1rem)] ring-1 ring-border/60",
        )}
      >
        <motion.div
          layout={reduced ? false : "position"}
          layoutDependency={docked}
          className={cn(
            "flex min-h-0 w-full min-w-0 flex-col bg-card",
            !floating && "border-l border-border",
          )}
        >
          <div
            ref={dockBadge.ref}
            onPointerDown={startDrag}
            className={cn(
              "flex h-10 shrink-0 touch-none select-none items-center gap-2 border-b px-3",
              !expanded && "cursor-grab active:cursor-grabbing",
            )}
          >
            <span className="text-xs font-semibold text-foreground">Transaktionen</span>
            {dockBadge.isNew && <NewBadge className="px-1 text-[8px]" />}
            <AnimatePresence initial={false}>
              {transactions.length > 0 && (
                <motion.span
                  key="presence"
                  {...presence("pop")}
                  className="inline-flex size-4 items-center justify-center rounded-full bg-amber-500/15 text-[10px] font-bold text-amber-600 dark:text-amber-400"
                >
                  {transactions.length}
                </motion.span>
              )}
            </AnimatePresence>
            <button
              ref={fullscreen.ref}
              type="button"
              onClick={() => setExpanded(!expanded)}
              aria-label={expanded ? "Transaktionen verkleinern" : "Transaktionen im Vollbild"}
              aria-pressed={expanded}
              title={expanded ? "Verkleinern" : "Vollbild"}
              className="relative ml-auto inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              {expanded ? (
                <Minimize2Icon className="size-3.5" />
              ) : (
                <Maximize2Icon className="size-3.5" />
              )}
              {fullscreen.isNew && (
                <NewBadge className="absolute -right-1 -top-2 px-1 text-[8px]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              aria-label="Transaktionen schließen"
              className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>

          <ScrollArea className="min-h-0 flex-auto [&_[data-slot=scroll-area-viewport]>div]:!block">
            <div className={cn("space-y-3 p-3", expanded && "mx-auto max-w-5xl")}>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {perTable && capabilities.table_transactions
                  ? "Vorgemerkt, noch nicht in der Datenbank. Commit übernimmt je Tabelle."
                  : perTable
                    ? "Vorgemerkt, noch nicht in der Datenbank. Commit übernimmt alle Tabellen gemeinsam."
                    : "Vorgemerkt, noch nicht in der Datenbank. Commit übernimmt Tabellen und SQL gemeinsam."}
              </p>
              <AnimatePresence initial={false}>
                {transactions.length === 0 && (
                  <motion.div
                    key="presence"
                    {...appear("rise")}
                    className="flex flex-col items-center gap-2 py-12 text-center"
                  >
                    <div className="rounded-full border border-border/60 bg-muted/30 p-3">
                      <CheckIcon className="size-5 text-muted-foreground" />
                    </div>
                    <p className="text-xs font-medium text-muted-foreground">
                      Keine offenen Transaktionen
                    </p>
                    <p className="max-w-[220px] text-[10px] leading-relaxed text-muted-foreground">
                      Schreiboperationen (UPDATE, INSERT, DELETE) werden automatisch in einer
                      Transaktion ausgeführt.
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
              {transactions.map((tx) => (
                <TransactionCard key={tx.txId} tx={tx} />
              ))}
            </div>
          </ScrollArea>
        </motion.div>
      </motion.section>
    </>
  );
}
