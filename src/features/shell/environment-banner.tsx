import { LockKeyhole, ShieldAlert, Unlock } from "lucide-react";
import type { SavedConnection } from "@/lib/connections";
import {
  useConnectionEnvironment,
  useWriteModeRemaining,
  useWriteModeStore,
  WRITE_MODE_MINUTES,
} from "@/lib/environments-core";
import { useSettingsStore } from "@/lib/settings";

function formatRemaining(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const actionClass =
  "flex h-5 cursor-pointer items-center gap-1 rounded-full bg-white/20 px-1.5 transition-colors hover:bg-white/35 active:bg-white/45";

export function EnvironmentBanner({ connection }: { connection: SavedConnection | null }) {
  const environment = useConnectionEnvironment(connection);
  const productionReadOnly = useSettingsStore((state) => state.productionReadOnly);
  const remaining = useWriteModeRemaining(connection?.id);

  if (!connection || environment?.value !== "production") return null;

  return (
    <div
      role="status"
      aria-label="Produktionsumgebung"
      title={`Produktion · ${connection.name}`}
      className="flex h-6 shrink-0 items-center gap-1 rounded-full py-0.5 pr-0.5 pl-2 text-[11px] font-semibold whitespace-nowrap text-white"
      style={{ backgroundColor: environment.color }}
    >
      <ShieldAlert className="size-3.5 shrink-0" />
      <span className="tracking-wide">PROD</span>
      {productionReadOnly && remaining === null && (
        <button
          type="button"
          className={actionClass}
          title={`Schreibmodus für ${WRITE_MODE_MINUTES} min aktivieren`}
          aria-label={`Schreibmodus für ${WRITE_MODE_MINUTES} min aktivieren`}
          onClick={() => useWriteModeStore.getState().unlock(connection.id)}
        >
          <LockKeyhole className="size-3" />
        </button>
      )}
      {productionReadOnly && remaining !== null && (
        <button
          type="button"
          className={actionClass}
          title="Schreibmodus beenden"
          aria-label="Schreibmodus beenden"
          onClick={() => useWriteModeStore.getState().unlock(connection.id, 0)}
        >
          <Unlock className="size-3" />
          <span className="tabular-nums">{formatRemaining(remaining)}</span>
        </button>
      )}
      {!productionReadOnly && <span className="pr-1.5" />}
    </div>
  );
}
