import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { copyText } from "@/lib/clipboard";
import { hintForPlatform } from "@/lib/drivers";
import { useProvidersStore } from "@/lib/providers";
import type { OracleClient } from "./use-oracle-client";

interface Props {
  client: OracleClient;
}

export function OracleClientBox({ client }: Props) {
  const [copied, setCopied] = useState(false);
  const hint = useProvidersStore((state) => {
    const status = state.providers.find((provider) => provider.kind === "oracle")?.driver_status;
    return status && hintForPlatform(status);
  });
  const { loading, error, megabytes, automatic } = client;
  const canLoad = automatic && !error;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-500/10 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-sm font-medium">
          {loading
            ? "Lädt von oracle.com"
            : error
              ? "Der Client ließ sich nicht einrichten"
              : "l8db braucht ihn für Oracle"}
        </p>
        <p className="line-clamp-3 text-xs break-words text-muted-foreground tabular-nums">
          {loading
            ? megabytes
              ? `${megabytes} MB geladen`
              : "Startet …"
            : (error ?? "Liegt er schon auf diesem PC? Dann wähle den Ordner.")}
        </p>
      </div>
      {loading ? (
        <Spinner className="size-4" />
      ) : (
        <div className="flex flex-wrap gap-2">
          {!canLoad && hint && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void copyText(hint.url).then(() => setCopied(true))}
            >
              {copied ? "Kopiert" : "Link für die IT kopieren"}
            </Button>
          )}
          <Button
            size="sm"
            variant={canLoad ? "outline" : "default"}
            onClick={() => void client.choose()}
          >
            Ordner wählen
          </Button>
          {automatic && (
            <Button
              size="sm"
              variant={canLoad ? "default" : "outline"}
              onClick={() => void client.load()}
            >
              {error ? "Erneut laden" : "Laden"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
