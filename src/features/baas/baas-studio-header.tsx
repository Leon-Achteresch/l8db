import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { InlineError } from "@/components/motion/inline-error";
import { SidebarConnectionPicker } from "@/features/sidebar/app-sidebar-panel/sidebar-connection-picker";
import { useActiveConnection, useConnectionsStore } from "@/lib/connections";
import { activateConnectionWithToast, useConnectionSwitch } from "@/lib/ssh";

export function BaasStudioHeader({
  provider,
  id,
  name,
  error,
  actions,
}: {
  provider: string;
  id: string;
  name: string;
  error?: string | null;
  actions?: { label: string; icon: ReactNode; onSelect: () => void }[];
}) {
  const navigate = useNavigate();
  const activeConnection = useActiveConnection();
  const isSwitching = useConnectionSwitch((state) => state.isSwitching);
  const switchTargetId = useConnectionSwitch((state) => state.targetId);
  const switchTarget = useConnectionsStore((state) =>
    state.connections.find((connection) => connection.id === switchTargetId),
  );
  return (
    <>
      <SidebarConnectionPicker
        activeConnection={activeConnection}
        busyId={isSwitching ? switchTargetId : null}
        isSwitching={isSwitching}
        switchTarget={switchTarget}
        current={{ id: `baas:${provider}:${id}`, name, providerId: provider }}
        actions={actions}
        onSelect={(connectionId) => {
          if (useConnectionSwitch.getState().isSwitching) return;
          void activateConnectionWithToast(connectionId).then((ok) => {
            if (ok) void navigate({ to: "/" });
          });
        }}
      />
      <InlineError className="mt-2 px-1 text-xs text-destructive">{error}</InlineError>
    </>
  );
}
