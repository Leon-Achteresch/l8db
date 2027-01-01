import { toast } from "sonner";
import { create } from "zustand";
import { appRouter } from "@/lib/app-router";
import { withTimeout } from "@/lib/async";
import { connectionError, isAuthFailure, isProfileConnection } from "@/lib/connection-url";
import {
  activeCloudAuth,
  initActiveConnectionSecret,
  useConnectionsStore,
  usesTunnel,
} from "@/lib/connections";
import { closeSshTunnel } from "@/lib/db/admin";
import { testConnectionString } from "@/lib/db/providers";
import {
  claimWindowConnection,
  connectionInOtherWindow,
  setWindowConnection,
} from "@/lib/db/windows";
import { ensurePassword, isPasswordless } from "@/lib/password-prompt";
import { useSettingsStore } from "@/lib/settings";
import { hasStagedChanges } from "@/lib/staged-edits";
import { getTransactionForConnection } from "@/lib/transactions";
import { effectiveConnectionString } from "./connection-string";
import { detectServerProduct } from "./server-product";
import { ensureSshTunnel, type TunnelOutcome } from "./tunnel";

interface ConnectionSwitchState {
  targetId: string | null;
  isSwitching: boolean;
  errorId: string | null;
}

export const useConnectionSwitch = create<ConnectionSwitchState>(() => ({
  targetId: null,
  isSwitching: false,
  errorId: null,
}));

function sharedWithOtherWindow(id: string): Promise<boolean> {
  return connectionInOtherWindow(id)
    .then(Boolean)
    .catch(() => false);
}

async function performActivation(
  id: string | null,
  sshPassword?: string | null,
): Promise<TunnelOutcome> {
  useConnectionSwitch.setState({ targetId: id, isSwitching: true, errorId: null });
  let claimed = false;
  try {
    const store = useConnectionsStore.getState();
    const previous = store.connections.find((entry) => entry.id === store.activeId);
    const next = id ? store.connections.find((entry) => entry.id === id) : undefined;
    if (previous && previous.id !== id && getTransactionForConnection(previous.id)) {
      return {
        ok: false,
        error:
          "Schließe zuerst die offene Transaktion ab: Übernehmen oder Zurückrollen im Transaktionspanel.",
      };
    }
    if (previous && previous.id !== id && hasStagedChanges(previous.id)) {
      return {
        ok: false,
        error: "Schließe zuerst die gesammelten Änderungen ab: Übernehmen oder Verwerfen.",
      };
    }
    if (id && !next) return { ok: false, error: "Verbindung nicht gefunden." };
    if (next && isProfileConnection(next.kind) && usesTunnel(next))
      return { ok: false, error: "Netzwerkzugang für diese Verbindung wird im Profil verwaltet." };
    if (usesTunnel(next)) {
      claimed = true;
      await claimWindowConnection(next.id).catch(() => undefined);
      const outcome = await ensureSshTunnel(next, sshPassword);
      if (!outcome.ok) return outcome;
    }
    if (next) {
      try {
        const current = useConnectionsStore.getState().connections.find((entry) => entry.id === id);
        if (!current) return { ok: false, error: "Verbindung wurde entfernt." };
        await withTimeout(
          testConnectionString(current.kind, effectiveConnectionString(current)),
          (useSettingsStore.getState().connectionTimeout + 5) * 1000,
          "Verbindungstest hat nicht geantwortet (Timeout). Prüfe VPN und Host.",
        );
        if (
          useConnectionsStore.getState().connections.find((entry) => entry.id === id) !== current
        ) {
          return {
            ok: false,
            error: "Die Verbindung wurde während des Tests geändert. Bitte erneut verbinden.",
          };
        }
      } catch (error) {
        if (usesTunnel(next) && previous?.id !== next.id) {
          if (!(await sharedWithOtherWindow(next.id)))
            await closeSshTunnel(next.id).catch(() => undefined);
          useConnectionsStore.setState((state) => ({
            connections: state.connections.map((entry) =>
              entry.id === next.id ? { ...entry, tunnelPort: null } : entry,
            ),
          }));
        }
        return { ok: false, error: connectionError(error) };
      }
    }
    if (previous?.tunnelPort && previous.id !== id) {
      try {
        if (!(await sharedWithOtherWindow(previous.id))) await closeSshTunnel(previous.id);
      } catch {
        toast.warning("Der bisherige Netzwerk-Tunnel konnte nicht geschlossen werden.");
      }
      useConnectionsStore.setState((state) => ({
        connections: state.connections.map((entry) =>
          entry.id === previous.id ? { ...entry, tunnelPort: null } : entry,
        ),
      }));
    }
    let activated = false;
    const activate = () => {
      if (activated) return;
      activated = true;
      store.setActiveId(id);
    };
    const router = id !== store.activeId ? appRouter() : null;
    if (router) {
      const { pathname } = router.state.location;
      if (pathname !== "/" && !pathname.startsWith("/connections")) {
        const unsubscribe = router.subscribe("onBeforeRouteMount", activate);
        try {
          await router.navigate({ to: "/", replace: true });
        } finally {
          unsubscribe();
        }
      }
    }
    activate();
    const active = useConnectionsStore.getState().connections.find((entry) => entry.id === id);
    if (active) void detectServerProduct(active);
    return { ok: true };
  } finally {
    const { activeId } = useConnectionsStore.getState();
    if (claimed && activeId !== id) void setWindowConnection(activeId).catch(() => undefined);
    useConnectionSwitch.setState({ targetId: null, isSwitching: false });
  }
}

let activationQueue: Promise<unknown> = Promise.resolve();

export function activateConnection(
  id: string | null,
  sshPassword?: string | null,
): Promise<TunnelOutcome> {
  const result = activationQueue.then(async () => {
    const outcome = await performActivation(id, sshPassword);
    if (!outcome.ok && id) {
      useConnectionSwitch.setState({ errorId: id });
    }
    return outcome;
  });
  activationQueue = result.catch(() => undefined);
  return result;
}

export async function activateConnectionWithToast(
  id: string | null,
  sshPassword?: string | null,
): Promise<boolean> {
  const target = id
    ? useConnectionsStore.getState().connections.find((entry) => entry.id === id)
    : null;
  const label = target?.name ?? "Verbindung";
  if (id) await initActiveConnectionSecret(id).catch(() => undefined);
  if (id && !(await ensurePassword(id))) {
    if (useConnectionsStore.getState().activeId === id) await activateConnection(null);
    return false;
  }
  const pending = useSettingsStore.getState().dynamicIsland
    ? null
    : toast.loading(id ? `Verbinde mit „${label}“…` : "Trenne Verbindung…");
  try {
    let outcome = await activateConnection(id, sshPassword);
    while (
      id &&
      !outcome.ok &&
      isAuthFailure(outcome.error) &&
      !(target && (isPasswordless(target.kind) || activeCloudAuth(target.kind, target.cloudAuth)))
    ) {
      if (pending !== null) toast.dismiss(pending);
      if (
        !(await ensurePassword(
          id,
          `Anmeldung bei „${label}“ fehlgeschlagen (${outcome.error ?? "unbekannt"}). Passwort erneut eingeben.`,
        ))
      ) {
        if (useConnectionsStore.getState().activeId === id) await activateConnection(null);
        return false;
      }
      outcome = await activateConnection(id, sshPassword);
    }
    if (!outcome.ok) {
      toast.error(outcome.error ?? "Verbindung konnte nicht aktiviert werden.");
    } else if (id) {
      toast.success(`Mit „${label}“ verbunden`);
    } else {
      toast.success("Verbindung getrennt");
    }
    return outcome.ok;
  } catch (error) {
    toast.error(String(error));
    return false;
  } finally {
    if (pending !== null) toast.dismiss(pending);
  }
}

export function restoreSshTunnel(): Promise<void> {
  const result = activationQueue.then(async () => {
    const store = useConnectionsStore.getState();
    const active = store.connections.find((entry) => entry.id === store.activeId);
    if (!usesTunnel(active)) return;
    const outcome = await ensureSshTunnel(active);
    if (!outcome.ok) {
      toast.error(
        `${active?.commandTunnel?.command ? "Befehls-Tunnel" : active?.ssh?.host ? "SSH-Tunnel" : "Proxy-Tunnel"} fehlgeschlagen: ${outcome.error ?? "Unbekannter Fehler"}`,
      );
      await performActivation(null);
    }
  });
  activationQueue = result.catch(() => undefined);
  return result;
}
