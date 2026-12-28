import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ProviderLogo } from "@/components/provider-logo";
import type { BaasConnection } from "@/features/baas/use-baas-connections";
import type { SavedConnection } from "@/lib/connections";
import { SidebarConnectionTriggerContent } from "./sidebar-connection-trigger";

const SidebarConnectionPickerPanel = lazy(() =>
  import("./sidebar-connection-picker-panel").then(({ SidebarConnectionPickerPanel }) => ({
    default: SidebarConnectionPickerPanel,
  })),
);

const SupabaseDatabaseConnectDialog = lazy(() =>
  import("@/features/baas/supabase-database-connect-dialog").then(
    ({ SupabaseDatabaseConnectDialog }) => ({ default: SupabaseDatabaseConnectDialog }),
  ),
);

interface Props {
  activeConnection: SavedConnection | null;
  busyId: string | null;
  isSwitching: boolean;
  switchTarget: SavedConnection | undefined;
  onSelect: (id: string) => void;
  current?: { id: string; name: string; providerId: string };
  actions?: { label: string; icon: ReactNode; onSelect: () => void }[];
}

export function SidebarConnectionPicker({
  activeConnection,
  busyId,
  isSwitching,
  switchTarget,
  onSelect,
  current,
  actions,
}: Props) {
  const activeId = current?.id ?? activeConnection?.id;
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [panelHeight, setPanelHeight] = useState(40);
  const [connecting, setConnecting] = useState<BaasConnection | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  const closeAndFocus = useCallback(() => {
    close();
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, [close]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [close, open]);

  useEffect(() => {
    if (isSwitching) close();
  }, [close, isSwitching]);

  return (
    <div ref={rootRef} className="relative h-10 w-full">
      <motion.div
        initial={false}
        animate={{ height: open ? panelHeight : 40 }}
        transition={{
          height: reduceMotion
            ? { duration: 0 }
            : open
              ? { type: "spring", stiffness: 300, damping: 28, mass: 0.82 }
              : { duration: 0.26, ease: [0.4, 0, 0.2, 1] },
        }}
        className="absolute inset-x-0 top-0 z-30 overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-sm has-[[data-tour=sidebar-connection]:focus-visible]:ring-2 has-[[data-tour=sidebar-connection]:focus-visible]:ring-inset has-[[data-tour=sidebar-connection]:focus-visible]:ring-ring"
      >
        <AnimatePresence initial={false} mode="popLayout">
          {!open ? (
            <motion.button
              key="trigger"
              ref={triggerRef}
              type="button"
              data-tour="sidebar-connection"
              aria-expanded={false}
              onClick={() => setOpen(true)}
              className="flex h-10 w-full min-w-0 items-center gap-2 px-3 text-left text-xs hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none"
            >
              {current && !isSwitching ? (
                <>
                  <ProviderLogo providerId={current.providerId} className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{current.name}</span>
                </>
              ) : (
                <SidebarConnectionTriggerContent
                  isSwitching={isSwitching}
                  switchTarget={switchTarget}
                  activeConnection={activeConnection}
                />
              )}
            </motion.button>
          ) : (
            <Suspense key="panel" fallback={null}>
              <SidebarConnectionPickerPanel
                activeConnection={activeConnection}
                activeId={activeId}
                busyId={busyId}
                isSwitching={isSwitching}
                current={current}
                actions={actions}
                onSelect={onSelect}
                onConnectSupabase={setConnecting}
                onClose={close}
                onCloseAndFocus={closeAndFocus}
                onPanelHeight={setPanelHeight}
              />
            </Suspense>
          )}
        </AnimatePresence>
      </motion.div>
      {connecting && (
        <Suspense fallback={null}>
          <SupabaseDatabaseConnectDialog
            reference={connecting.id}
            name={connecting.name}
            apiUrl={connecting.url}
            open
            onOpenChange={(next) => {
              if (!next) setConnecting(null);
            }}
            onConnected={onSelect}
          />
        </Suspense>
      )}
    </div>
  );
}
