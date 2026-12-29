import { withTimeout } from "@/lib/async";
import {
  connectionUrlString,
  isProfileConnection,
  kindFromUrl,
  multiHostUrl,
  parseConnectionUrl,
} from "@/lib/connection-url";
import {
  type CloudAuth,
  cloudAuthConnectionString,
  type SavedConnection,
  type SshAuth,
} from "@/lib/connections";
import type { DatabaseKind, ProviderInfo, SslMode } from "@/lib/db";
import { extractUrlPassword, injectUrlPassword, loadSecret, withSslModeParam } from "@/lib/secrets";
import { useSettingsStore } from "@/lib/settings";
import {
  closeSshTunnel,
  openNetworkTunnel,
  proxySecretAccount,
  sshSecretAccount,
  tunneledConnectionString,
} from "@/lib/ssh";
import type { Mode } from "./types";
import type { NetworkDraft } from "./use-network-draft";

export interface ConnectionUrlActionsContext {
  mode: Mode;
  value: string;
  kind: DatabaseKind;
  providers: ProviderInfo[];
  info: ProviderInfo;
  ssl: SslMode;
  file: string;
  tnsAlias: string;
  user: string;
  password: string;
  host: string;
  port: string;
  database: string;
  extraParams: string;
  windowsAuth: boolean;
  withSsl: (url: string) => string;
  sshEnabled: boolean;
  sshPort: string;
  sshHost: string;
  sshUser: string;
  sshAuth: SshAuth;
  sshKey: string;
  sshPassword: string;
  network: NetworkDraft;
  connection: SavedConnection | undefined;
  cloudAuth: CloudAuth | null;
}

function withEditorPassword(value: string, password: string): string {
  if (extractUrlPassword(value)) return value;
  const placeholder = /(?:password|pwd)\s*=/i.test(value);
  if (!password) {
    if (placeholder) throw new Error("Gib das Passwort ein.");
    return value;
  }
  if (!value.includes("://")) {
    const separator = value.includes(";") ? ";" : " ";
    return injectUrlPassword(
      placeholder ? value : `${value.trimEnd().replace(/;$/, "")}${separator}Password=***`,
      password,
    );
  }
  const injected = injectUrlPassword(value, password);
  return injected === value ? injectUrlPassword(value.replace("://", "://@"), password) : injected;
}

export function createConnectionUrlActions(ctx: ConnectionUrlActionsContext) {
  const {
    mode,
    value,
    kind,
    providers,
    info,
    ssl,
    file,
    tnsAlias,
    user,
    password,
    host,
    port,
    database,
    extraParams,
    windowsAuth,
    withSsl,
    sshEnabled,
    sshPort,
    sshHost,
    sshUser,
    sshAuth,
    sshKey,
    sshPassword,
    network,
    connection,
    cloudAuth,
  } = ctx;

  function makeUrl() {
    if (mode === "string") {
      const inputKind = kindFromUrl(value) ?? kind;
      const inputInfo = providers.find((entry) => entry.kind === inputKind) ?? info;
      if (!value.trim()) {
        throw new Error(
          inputInfo.file_based
            ? "Gib den Pfad zur Datenbankdatei an."
            : "Gib eine Verbindungs-URL ein, z. B. postgresql://…",
        );
      }
      if (inputInfo.file_based) return parseConnectionUrl(value, inputKind).toString();
      const connectionString = connectionUrlString(withEditorPassword(value, password), inputKind);
      return inputInfo.capabilities.ssl
        ? withSslModeParam(connectionString, ssl)
        : connectionString;
    }
    if (isProfileConnection(kind)) throw new Error("Nutze den Profilverweis im URL-Modus.");
    if (info.file_based) return parseConnectionUrl(file, kind).toString();
    if (mode === "tns") {
      const alias = tnsAlias.trim();
      if (!alias) throw new Error("Wähle einen TNS-Alias aus.");
      if (!user.trim()) throw new Error("Der Benutzer ist erforderlich.");
      const auth = `${encodeURIComponent(user.trim())}${password ? `:${encodeURIComponent(password)}` : ""}@`;
      return parseConnectionUrl(
        `oracle://${auth}${encodeURIComponent(alias)}/?connect_string=${encodeURIComponent(alias)}`,
        kind,
      ).toString();
    }
    if (!host.trim())
      throw new Error(
        kind === "bigquery"
          ? "Die Projekt-ID ist erforderlich."
          : kind === "snowflake"
            ? "Der Account-Identifier ist erforderlich."
            : "Der Host ist erforderlich.",
      );
    if (port) validatePort(port);
    const trimmedHost = host.trim();
    if (/^[^:[\]]+:\d*$/.test(trimmedHost))
      throw new Error("Trage den Port im Feld „Port“ ein, nicht im Host.");
    const hostname =
      trimmedHost.includes(":") && !trimmedHost.startsWith("[") ? `[${trimmedHost}]` : trimmedHost;
    const auth =
      user.trim() || password
        ? `${encodeURIComponent(user.trim())}${password ? `:${encodeURIComponent(password)}` : ""}@`
        : "";
    let url: URL;
    try {
      url = new URL(
        `${info.url_schemes[0]}://${auth}${hostname}${port ? `:${port}` : ""}/${encodeURIComponent(database.trim())}`,
      );
    } catch {
      throw new Error("Der Host enthält ungültige Zeichen, z. B. Leerzeichen.");
    }
    url.search = extraParams;
    if (info.driver.type === "odbc" && info.driver.driver && !/[?&]driver=/i.test(url.search))
      url.searchParams.set("Driver", info.driver.driver);
    if (windowsAuth) url.searchParams.set("trusted_connection", "true");
    return withSsl(parseConnectionUrl(url.toString(), kind).toString());
  }

  function validatePort(candidate: string) {
    if (!/^\d+$/.test(candidate) || Number(candidate) < 1 || Number(candidate) > 65535)
      throw new Error("Ports müssen zwischen 1 und 65535 liegen.");
  }

  function jumpHostsConfig() {
    return network.jumpHosts.map((jump, index) => {
      const label = `Sprung-Host ${index + 1}`;
      validatePort(jump.port);
      if (!jump.host.trim() || !jump.user.trim())
        throw new Error(`${label}: Host und Benutzer sind erforderlich.`);
      if (jump.auth === "key" && !jump.keyFile.trim())
        throw new Error(`${label}: Wähle eine SSH-Key-Datei.`);
      if (jump.auth === "password" && !jump.secret)
        throw new Error(`${label}: Das SSH-Passwort fehlt.`);
      return {
        host: jump.host.trim(),
        port: Number(jump.port),
        user: jump.user.trim(),
        auth: jump.auth,
        keyFile: jump.auth === "key" ? jump.keyFile.trim() : "",
        ...(jump.auth === "agent" && jump.agentSocket.trim()
          ? { agentSocket: jump.agentSocket.trim() }
          : {}),
      };
    });
  }

  async function configuration() {
    const inputKind = mode === "string" ? (kindFromUrl(value) ?? kind) : kind;
    const inputInfo = providers.find((entry) => entry.kind === inputKind) ?? info;
    const connectionString = makeUrl();
    const target = inputInfo.file_based ? null : parseConnectionUrl(connectionString, inputKind);
    const useSsh = inputInfo.capabilities.ssh && sshEnabled;
    const useProxy = Boolean(target) && inputInfo.capabilities.ssh && network.proxyEnabled;
    if (useSsh) {
      validatePort(sshPort);
      if (!sshHost.trim() || !sshUser.trim())
        throw new Error("SSH-Host und SSH-Benutzer sind erforderlich.");
      if (sshAuth === "key" && !sshKey.trim()) throw new Error("Wähle eine SSH-Key-Datei.");
    }
    if (useProxy) {
      if (!network.proxyHost.trim()) throw new Error("Der Proxy-Host ist erforderlich.");
      validatePort(network.proxyPort);
    }
    const useCommand = Boolean(target) && inputInfo.capabilities.ssh && network.commandEnabled;
    if (useSsh || useProxy || useCommand) {
      if (/^mongodb\+srv:/i.test(connectionString))
        throw new Error(
          "mongodb+srv über einen Tunnel geht nicht: die Hosts kommen per DNS, ein einzelner weitergeleiteter Port reicht nicht. Nutze mongodb:// mit einem Host.",
        );
      if (multiHostUrl(connectionString))
        throw new Error(
          "Mehrere Hosts lassen sich nicht über einen Tunnel verbinden. Gib genau einen Host an.",
        );
    }
    if (useCommand) {
      if (useSsh || useProxy)
        throw new Error("Ein Tunnel-Befehl lässt sich nicht mit SSH oder Proxy kombinieren.");
      if (!network.commandTemplate.trim()) throw new Error("Der Tunnel-Befehl fehlt.");
      if (network.commandLocalPort.trim()) validatePort(network.commandLocalPort.trim());
      else if (!network.commandTemplate.includes("{localPort}"))
        throw new Error(
          "Der Tunnel-Befehl muss {localPort} enthalten oder einen festen lokalen Port angeben.",
        );
      if (!/^\d+$/.test(network.commandTimeout.trim()) || Number(network.commandTimeout) < 1)
        throw new Error("Das Zeitlimit muss eine positive Zahl in Sekunden sein.");
    }
    const jumpHosts = useSsh ? jumpHostsConfig() : [];
    const secret =
      sshAuth === "agent"
        ? ""
        : sshPassword ||
          (connection && useSsh ? await loadSecret(sshSecretAccount(connection.id)) : null) ||
          "";
    if (useSsh && sshAuth === "password" && !secret) throw new Error("Das SSH-Passwort fehlt.");
    const proxyUser = network.proxyUser.trim();
    const proxySecret = proxyUser
      ? network.proxyPassword ||
        (connection && useProxy ? await loadSecret(proxySecretAccount(connection.id)) : null) ||
        ""
      : "";
    return {
      connectionString,
      secret,
      secrets: {
        ssh: secret || null,
        jumps: network.jumpHosts.map((jump) => (jump.auth === "agent" ? "" : jump.secret)),
        proxy: proxySecret || null,
      },
      kind: inputKind,
      ssh:
        useSsh && target
          ? {
              host: sshHost.trim(),
              port: Number(sshPort),
              user: sshUser.trim(),
              auth: sshAuth,
              keyFile: sshKey.trim(),
              ...(sshAuth === "agent" && network.sshAgentSocket.trim()
                ? { agentSocket: network.sshAgentSocket.trim() }
                : {}),
              ...(jumpHosts.length ? { jumpHosts } : {}),
              remoteHost: target.hostname.replace(/^\[|\]$/g, ""),
              remotePort: Number(target.port || inputInfo.default_port || 0),
            }
          : null,
      proxy: useProxy
        ? {
            type: network.proxyType,
            host: network.proxyHost.trim(),
            port: Number(network.proxyPort),
            ...(proxyUser ? { username: proxyUser } : {}),
          }
        : null,
      commandTunnel: useCommand
        ? {
            command: network.commandTemplate.trim(),
            localPort: network.commandLocalPort.trim() ? Number(network.commandLocalPort) : null,
            timeoutSecs: Number(network.commandTimeout),
            ...(network.passwordOptional ? { passwordOptional: true } : {}),
          }
        : null,
    };
  }

  async function withLiveUrl<T>(
    run: (kind: DatabaseKind, url: string) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const tunnelId = `test-${crypto.randomUUID()}`;
    let tunnelOpened = false;
    let finished = false;
    const aborted = new Promise<never>((_, reject) =>
      signal?.addEventListener("abort", () => reject(new Error("Test abgebrochen.")), {
        once: true,
      }),
    );
    aborted.catch(() => undefined);
    const step = <V>(task: Promise<V>) => (signal ? Promise.race([task, aborted]) : task);
    try {
      const config = await step(configuration());
      let url = cloudAuthConnectionString(config.connectionString, {
        kind: config.kind,
        cloudAuth,
      });
      if (config.ssh || config.proxy || config.commandTunnel) {
        const opening = openNetworkTunnel(
          tunnelId,
          config,
          config.secrets,
          useSettingsStore.getState().sshTrustNewHosts,
        );
        opening.then(
          () => {
            if (finished && !tunnelOpened) void closeSshTunnel(tunnelId).catch(() => undefined);
          },
          () => undefined,
        );
        const tunnel = await step(opening);
        tunnelOpened = true;
        url = tunneledConnectionString(url, tunnel.local_port, config.kind);
      }
      const timeoutMs = (useSettingsStore.getState().connectionTimeout + 5) * 1000;
      return await step(
        withTimeout(
          run(config.kind, url),
          timeoutMs,
          `Zeitüberschreitung nach ${timeoutMs / 1000} s. Prüfe Host, Port und Firewall.`,
        ),
      );
    } finally {
      finished = true;
      if (tunnelOpened) await closeSshTunnel(tunnelId).catch(() => undefined);
    }
  }

  return { makeUrl, validatePort, configuration, withLiveUrl };
}
