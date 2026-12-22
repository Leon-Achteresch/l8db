import { useQueryClient } from "@tanstack/react-query";
import { useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { usePasswordManager } from "@/features/community-extensions/password-manager";
import { initialSslMode } from "@/lib/connection-defaults";
import { detectProvider, isProfileConnection, kindFromUrl } from "@/lib/connection-url";
import type { ConnectionEnvironment, SshAuth } from "@/lib/connections";
import { oracleTnsNames, type SslMode } from "@/lib/db";
import { useDbThemeStore } from "@/lib/db-theme";
import { useExtensionHost } from "@/lib/extensions/react-context";
import type { MaskRule } from "@/lib/masking";
import { useProvidersStore } from "@/lib/providers";
import { extractUrlPassword, loadSecret, scrubUrlPassword, withSslModeParam } from "@/lib/secrets";
import { useSettingsStore } from "@/lib/settings";
import type { SshConfigDraft } from "@/lib/ssh";
import { createConnectionInputActions } from "./connection-input-actions";
import { createConnectionOperations } from "./connection-operations";
import { createConnectionUrlActions } from "./connection-url-actions";
import { seedFields, seedMode } from "./seed";
import type { ConnectionEditorProps, Mode, TestResult } from "./types";
import { useCloudAuthDraft } from "./use-cloud-auth-draft";
import { jumpHostDraft, useNetworkDraft } from "./use-network-draft";

export function useConnectionEditor({
  connection,
  template,
  initialUrl,
  onSaved,
}: Omit<ConnectionEditorProps, "onCancel">) {
  const queryClient = useQueryClient();
  const providers = useProvidersStore((state) => state.providers);
  const seed = connection ?? template;
  const [name, setName] = useState(connection?.name ?? "");
  const extensionHost = useExtensionHost();
  const vault = usePasswordManager();
  const [storeInVault, setStoreInVault] = useState(connection ? Boolean(connection.vault) : true);
  const seedUrl = seed?.connectionString ?? initialUrl ?? "";
  const [value, setValue] = useState(() => scrubUrlPassword(seedUrl));
  const [provider, setProvider] = useState(
    seed
      ? detectProvider(seed.connectionString, seed.kind)
      : initialUrl
        ? detectProvider(initialUrl)
        : "postgres",
  );
  const info = providers.find((entry) => entry.id === provider) ?? providers[0];
  const kind = info.kind;
  const caps = info.capabilities;
  const initial = seedFields(seed, info, Boolean(template) && !connection);
  const [mode, setMode] = useState<Mode>(() =>
    initialUrl !== undefined ? "string" : seedMode(seed, info),
  );
  const [ssl, setSsl] = useState<SslMode>(() =>
    initialSslMode(
      value,
      useSettingsStore.getState().sslDefaultMode,
      seed?.sslMode,
      kind,
      provider,
    ),
  );
  const [showPassword, setShowPassword] = useState(false);
  const [host, setHost] = useState(initial.host);
  const [port, setPort] = useState(initial.port);
  const [database, setDatabase] = useState(initial.database);
  const [user, setUser] = useState(initial.user);
  const [password, setPassword] = useState(
    seed ? initial.password : (extractUrlPassword(seedUrl) ?? ""),
  );
  const [keychainPassword, setKeychainPassword] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [file, setFile] = useState(initial.file);
  const [extraParams, setExtraParams] = useState(initial.extraParams);
  const [trusted, setTrusted] = useState(initial.trusted);
  const [tnsAlias, setTnsAlias] = useState(initial.tnsAlias);
  const [tns, setTns] = useState<{ path: string | null; aliases: string[] } | null>(null);
  const [sshEnabled, setSshEnabled] = useState(Boolean(seed?.ssh?.host));
  const [sshHost, setSshHost] = useState(seed?.ssh?.host ?? "");
  const [sshPort, setSshPort] = useState(String(seed?.ssh?.port ?? 22));
  const [sshUser, setSshUser] = useState(seed?.ssh?.user ?? "");
  const [sshAuth, setSshAuth] = useState<SshAuth>(seed?.ssh?.auth ?? "key");
  const [sshKey, setSshKey] = useState(seed?.ssh?.keyFile ?? "");
  const [sshPassword, setSshPassword] = useState("");
  const setUrlValue = (next: string) => {
    const secret = extractUrlPassword(next);
    if (secret && secret !== password) {
      setPassword(secret);
      setPasswordTouched(true);
    }
    setValue(secret ? scrubUrlPassword(next) : next);
  };
  const network = useNetworkDraft(seed, connection?.id);
  const cloudAuth = useCloudAuthDraft(seed);
  const [result, setResult] = useState<TestResult>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const guided = !seed;
  const [step, setStep] = useState<1 | 2>(guided && initialUrl === undefined ? 1 : 2);
  const reduce = useReducedMotion();
  const setPreview = useDbThemeStore((state) => state.setPreview);
  const [tags, setTags] = useState(seed?.tags?.map((tag) => tag.name).join(", ") ?? "");
  const [color, setColor] = useState<string | null>(seed?.color ?? null);
  const [readOnly, setReadOnly] = useState(Boolean(seed?.readOnly));
  const [editorMetadataPrefetch, setEditorMetadataPrefetch] = useState(
    seed?.editorMetadataPrefetch !== false,
  );
  const [dateFormat, setDateFormat] = useState<"de" | null>(seed?.dateFormat ?? null);
  const [environment, setEnvironment] = useState<ConnectionEnvironment | null>(
    seed?.environment ?? null,
  );
  const [maskRules, setMaskRules] = useState<MaskRule[]>(seed?.maskRules ?? []);
  const [schemaFilter, setSchemaFilter] = useState<string[]>(seed?.schemas ?? []);
  const [showSingleSchemaSwitcher, setShowSingleSchemaSwitcher] = useState(
    seed?.showSingleSchemaSwitcher ?? true,
  );
  const [scannedSchemas, setScannedSchemas] = useState<string[] | null>(null);
  const [scannedUser, setScannedUser] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const busy = saving || result.status === "testing";
  const operation = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const withSsl = (url: string) => (caps.ssl ? withSslModeParam(url, ssl) : url);
  const windowsAuth = kind === "mssql" && trusted;
  const quickKind = kindFromUrl(value) ?? kind;
  const quickProviderId = value.trim() ? detectProvider(value, quickKind) : provider;
  const quickInfo = providers.find((entry) => entry.id === quickProviderId) ?? info;
  const cloudAuthValue = cloudAuth.resolve(mode === "string" ? quickKind : kind);
  const poolerWarning =
    (mode === "string" ? quickProviderId : provider) === "supabase" &&
    (port === "6543" || /:6543(?:\/|$)/.test(value));
  const advancedOpen = Boolean(
    seed?.ssh?.host ||
      seed?.proxy?.host ||
      seed?.commandTunnel?.command ||
      seed?.readOnly ||
      seed?.editorMetadataPrefetch === false ||
      seed?.dateFormat ||
      seed?.schemas?.length ||
      seed?.color ||
      seed?.environment ||
      seed?.maskRules?.length ||
      seed?.tags?.length ||
      seed?.cloudAuth?.mode,
  );

  function applySshConfig(draft: SshConfigDraft) {
    setSshEnabled(true);
    setSshHost(draft.host);
    setSshPort(String(draft.port));
    setSshUser(draft.user);
    setSshAuth(draft.auth);
    setSshKey(draft.keyFile);
    network.setSshAgentSocket(draft.agentSocket);
    network.setJumpHosts(draft.jumpHosts.map(jumpHostDraft));
  }

  useEffect(() => {
    if (mode === "string") setPreview(quickKind, quickProviderId);
    else setPreview(kind, provider);
    return () => setPreview(null);
  }, [mode, quickKind, quickProviderId, kind, provider, setPreview]);

  useEffect(() => {
    const id = connection?.id;
    if (!id || isProfileConnection(connection?.kind)) return;
    let active = true;
    void loadSecret(id)
      .then((secret) => {
        if (!active) return;
        if (!secret) return;
        setKeychainPassword(true);
        setPassword((current) => current || secret);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [connection?.id, connection?.kind]);

  useEffect(() => {
    if (result.status !== "testing") return;
    setElapsed(0);
    const startedAt = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(timer);
  }, [result.status]);

  useEffect(() => {
    if (mode === "tns" && !tns) void oracleTnsNames().then(setTns);
  }, [mode, tns]);

  const { makeUrl, configuration, withLiveUrl } = createConnectionUrlActions({
    mode,
    value,
    kind,
    providers,
    info,
    ssl,
    file,
    tnsAlias,
    user,
    password: cloudAuthValue ? "" : password,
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
    cloudAuth: cloudAuthValue,
  });

  const { test, cancelTest, scanSchemas, save } = createConnectionOperations({
    operation,
    abort,
    setResult,
    withLiveUrl,
    configuration,
    setScanning,
    setScanError,
    setScannedUser,
    setScannedSchemas,
    setSaving,
    name,
    providers,
    info,
    connection,
    queryClient,
    ssl,
    readOnly,
    editorMetadataPrefetch,
    dateFormat,
    schemaFilter,
    showSingleSchemaSwitcher,
    color,
    environment,
    maskRules,
    tags,
    cloudAuth: cloudAuthValue,
    passwordCleared: keychainPassword && !password && !cloudAuthValue,
    vault:
      vault && storeInVault && !isProfileConnection(mode === "string" ? quickKind : kind)
        ? { host: extensionHost, name: vault.name }
        : null,
    onSaved,
  });

  const { selectProvider, pasteConnectionString, switchMode, pickFile } =
    createConnectionInputActions({
      providers,
      mode,
      setProvider,
      setMode,
      setPreview,
      setResult,
      setHost,
      setPort,
      setDatabase,
      setUser,
      setPassword,
      setExtraParams,
      setTrusted,
      setFile,
      setTnsAlias,
      setValue: setUrlValue,
      value,
      setSsl,
      step,
      setStep,
      kind,
      info,
      makeUrl,
    });

  const databaseLabel =
    kind === "oracle"
      ? "Service-Name"
      : kind === "athena"
        ? "Katalog"
        : kind === "cassandra"
          ? "Keyspace"
          : kind === "redis"
            ? "Datenbank-Nummer"
            : kind === "influxdb"
              ? "Bucket / Datenbank"
              : kind === "elasticsearch"
                ? "Pfad-Präfix (optional)"
                : "Datenbank";
  const activeInfo = mode === "string" ? quickInfo : info;
  const snapshot = JSON.stringify(
    [
      name,
      value,
      provider,
      host,
      port,
      database,
      user,
      file,
      extraParams,
      trusted,
      tnsAlias,
      sshEnabled,
      sshHost,
      sshPort,
      sshUser,
      sshAuth,
      sshKey,
      sshPassword,
      network,
      cloudAuth,
      ssl,
      tags,
      color,
      readOnly,
      editorMetadataPrefetch,
      dateFormat,
      environment,
      maskRules,
      schemaFilter,
      showSingleSchemaSwitcher,
    ],
    (key, entry) => (key === "secret" ? undefined : entry),
  );
  const [initialSnapshot] = useState(snapshot);
  const dirty = passwordTouched || snapshot !== initialSnapshot;

  return {
    activeInfo,
    advancedOpen,
    applySshConfig,
    busy,
    cancelTest,
    caps,
    cloudAuth,
    cloudAuthActive: Boolean(cloudAuthValue),
    color,
    database,
    databaseLabel,
    dirty,
    environment,
    maskRules,
    setEnvironment,
    setMaskRules,
    elapsed,
    extraParams,
    file,
    guided,
    host,
    info,
    initial,
    kind,
    mode,
    name,
    network,
    password,
    pasteConnectionString,
    pickFile,
    poolerWarning,
    port,
    provider,
    providers,
    quickInfo,
    quickKind,
    quickProviderId,
    readOnly,
    editorMetadataPrefetch,
    dateFormat,
    reduce,
    result,
    save,
    saving,
    scanError,
    scanSchemas,
    scannedSchemas,
    scannedUser,
    scanning,
    schemaFilter,
    showSingleSchemaSwitcher,
    selectProvider,
    setColor,
    setDatabase,
    setExtraParams,
    setFile,
    setHost,
    setName,
    setPassword: (next: string) => {
      setPasswordTouched(true);
      setPassword(next);
    },
    setPort,
    setProvider,
    setReadOnly,
    setEditorMetadataPrefetch,
    setDateFormat,
    setResult,
    setSchemaFilter,
    setShowSingleSchemaSwitcher,
    setShowPassword,
    setSshAuth,
    setSshEnabled,
    setSshHost,
    setSshKey,
    setSshPassword,
    setSshPort,
    setSshUser,
    setSsl,
    setStep,
    setStoreInVault,
    setTags,
    setTns,
    setTnsAlias,
    setTrusted,
    setUser,
    setValue,
    setUrlValue,
    showPassword,
    sshAuth,
    sshEnabled,
    sshHost,
    sshKey,
    sshPassword,
    sshPort,
    sshUser,
    ssl,
    step,
    storeInVault,
    switchMode,
    vault,
    tags,
    test,
    tns,
    tnsAlias,
    trusted,
    user,
    value,
    windowsAuth,
  };
}
