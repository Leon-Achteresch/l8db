import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef } from "react";
import { JsonEditor } from "@/features/table/json-editor/json-editor";
import type { Json } from "@/lib/extensions/contracts";
import { useExtensionHost, useExtensionPanels } from "@/lib/extensions/react-context";
import { presence } from "@/lib/motion-presets";

export function ExtensionPanelView({
  extensionId,
  panelId,
}: {
  extensionId: string;
  panelId: string;
}) {
  const host = useExtensionHost();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const snapshot = useExtensionPanels().find(
    (p) => p.extensionId === extensionId && p.panelId === panelId,
  );

  useEffect(() => {
    const subscription = host.panels.outgoing.on(`${extensionId}:${panelId}`, (message) => {
      frameRef.current?.contentWindow?.postMessage({ source: "l8db-extension", message }, "*");
    });
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { source?: string; message?: Json };
      if (!data || data.source !== "l8db-webview") return;
      host.panelMessageFromWebview(extensionId, panelId, data.message ?? null);
    };
    window.addEventListener("message", onMessage);
    return () => {
      subscription.dispose();
      window.removeEventListener("message", onMessage);
    };
  }, [host, extensionId, panelId]);

  if (!snapshot) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 bg-background">
        <p className="text-sm text-muted-foreground font-medium">Panel nicht verfügbar.</p>
      </div>
    );
  }
  if (snapshot.json) {
    return (
      <div className="flex size-full min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
        <div className="shrink-0">
          <h1 className="text-sm font-semibold">{snapshot.title}</h1>
          <AnimatePresence initial={false}>
            {snapshot.json.description && (
              <motion.p
                key="presence"
                {...presence("rise")}
                className="mt-1 break-words text-xs text-muted-foreground"
              >
                {snapshot.json.description}
              </motion.p>
            )}
          </AnimatePresence>
        </div>
        <JsonEditor
          key={snapshot.updatedAt}
          text={snapshot.json.text}
          readOnly
          columnName={snapshot.json.filename ?? snapshot.title}
          className="h-full min-h-0 flex-1"
        />
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      title={snapshot.title}
      sandbox="allow-scripts"
      srcDoc={snapshot.html}
      className="size-full min-h-0 flex-1 border-0 bg-background"
    />
  );
}
