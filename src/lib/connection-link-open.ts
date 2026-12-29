import { toast } from "sonner";
import { type ConnectionLink, parseConnectionLink } from "@/lib/connection-link";
import { useConnectionLinkRequest } from "@/lib/connection-link-request";
import { connectionSummary } from "@/lib/connection-url";
import { useConnectionsStore } from "@/lib/connections";
import { kubernetesTunnelCommand } from "@/lib/db/admin";
import { activateConnectionWithToast } from "@/lib/ssh";
import { router } from "@/router";

const LOGIN_TIMEOUT_SECS = 120;

async function connect(id: string): Promise<void> {
  if (useConnectionsStore.getState().activeId === id || (await activateConnectionWithToast(id)))
    await router.navigate({ to: "/" });
}

function savedConnection(link: ConnectionLink, command: string) {
  return useConnectionsStore.getState().connections.find((entry) => {
    if (entry.kind !== link.kind || entry.commandTunnel?.command !== command) return false;
    const { user, database } = connectionSummary(entry.connectionString, entry.kind);
    return user === link.user && database === link.database;
  });
}

function showError(error: unknown): void {
  toast.error(error instanceof Error ? error.message : String(error));
}

export async function openConnectionLink(text: string): Promise<void> {
  if (useConnectionLinkRequest.getState().pending) return;
  const link = await parseConnectionLink(text);
  if (!link) {
    toast.error("Ungültiger l8db-Link");
    return;
  }
  try {
    const saved = savedConnection(link, await kubernetesTunnelCommand(link.kubernetes, false));
    if (!saved) {
      useConnectionLinkRequest.setState({ pending: link });
      return;
    }
    await kubernetesTunnelCommand(link.kubernetes, true);
    await connect(saved.id);
  } catch (error) {
    showError(error);
  }
}

export async function saveConnectionLink(link: ConnectionLink): Promise<void> {
  try {
    const command = await kubernetesTunnelCommand(link.kubernetes, true);
    const user = encodeURIComponent(link.user);
    const database = encodeURIComponent(link.database);
    const connection = useConnectionsStore.getState().addConnection({
      name: link.name,
      kind: link.kind,
      connectionString: `postgresql://${user}@localhost:${link.kubernetes.port}/${database}`,
      sslMode: "disable",
      commandTunnel: { command, timeoutSecs: LOGIN_TIMEOUT_SECS, passwordOptional: true },
      readOnly: true,
    });
    await connect(connection.id);
  } catch (error) {
    showError(error);
  }
}
