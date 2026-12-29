import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, FolderOpen, Import, Link2, Plus } from "lucide-react";
import { ProviderLogo } from "@/components/provider-logo";
import { WelcomeAction } from "@/features/connections/connections-view/welcome-action";
import { useOpenDatabaseFile } from "@/features/connections/use-open-database-file";
import { pasteText } from "@/lib/clipboard";
import { providerFor } from "@/lib/connection-url";
import { useConnectionsStore } from "@/lib/connections";
import { type ConnectionsRequest, useConnectionsRequest } from "@/lib/connections-request";
import { OnboardingField } from "./onboarding-field";
import type { OnboardingTool } from "./onboarding-tools";

const SHOWN = 4;

interface Props {
  tool: OnboardingTool | null;
  onImport: () => void;
  onOpen: (connectionId: string) => void;
  onFinish: () => void;
}

export function OnboardingConnect({ tool, onImport, onOpen, onFinish }: Props) {
  const navigate = useNavigate();
  const { opening, openFile } = useOpenDatabaseFile();
  const connections = useConnectionsStore((state) => state.connections);

  const start = async (request: ConnectionsRequest) => {
    await navigate({ to: "/connections" });
    useConnectionsRequest.setState({ request });
    onFinish();
  };

  return (
    <div className="space-y-6">
      {connections.length > 0 && (
        <OnboardingField label="Schon eingerichtet">
          <div className="space-y-1">
            {connections.slice(0, SHOWN).map((connection) => (
              <button
                key={connection.id}
                type="button"
                onClick={() => onOpen(connection.id)}
                className="group flex w-full items-center gap-3 rounded-xl bg-muted/60 px-3 py-2.5 text-left text-sm font-medium transition-colors hover:bg-muted active:bg-muted"
              >
                <ProviderLogo
                  providerId={providerFor(connection)?.id}
                  kind={connection.kind}
                  className="size-5"
                />
                <span className="min-w-0 flex-1 truncate">{connection.name}</span>
                <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </button>
            ))}
            {connections.length > SHOWN && (
              <button
                type="button"
                onClick={() => void navigate({ to: "/connections" }).then(onFinish)}
                className="px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                Alle {connections.length} ansehen
              </button>
            )}
          </div>
        </OnboardingField>
      )}
      <div className="space-y-1">
        {tool?.importFrom && (
          <WelcomeAction
            icon={Import}
            label={`Aus ${tool.label} übernehmen`}
            primary
            onClick={onImport}
          />
        )}
        <WelcomeAction
          icon={Plus}
          label="Neue Verbindung"
          primary={!tool?.importFrom && connections.length === 0}
          onClick={() => void start({ action: "new" })}
        />
        <WelcomeAction
          icon={Link2}
          label="Verbindungs-URL einfügen"
          onClick={() =>
            void pasteText()
              .catch(() => "")
              .then((url) => start({ action: "new", url }))
          }
        />
        <WelcomeAction
          icon={FolderOpen}
          label={opening ? "Datei wird geöffnet…" : "Datei öffnen"}
          description="SQLite, DuckDB, CSV, Parquet, SQL"
          disabled={opening}
          onClick={() => void openFile().then((opened) => opened && onFinish())}
        />
        {!tool?.importFrom && (
          <WelcomeAction
            icon={Import}
            label="Aus einem anderen Programm übernehmen"
            onClick={() => void start({ action: "import" })}
          />
        )}
      </div>
    </div>
  );
}
