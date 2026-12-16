import type { DatabaseKind, SslMode } from "@/lib/db";
import { ADAPTERS, type AdapterFacts } from "./adapters";

export interface TransportSource {
  params: Array<[string, string]>;
  sslMode: SslMode | null;
  urlScheme: "http" | "https" | null;
  portFromUrl: boolean;
  port: number | null;
}

export interface IntendedTransport {
  tls: boolean | null;
  verify: boolean | null;
  port: number | null;
}

export interface ResolvedTransport {
  scheme: string;
  port: number | null;
  params: Array<[string, string]>;
  sslMode: SslMode;
  intended: IntendedTransport;
  verifyOff: boolean;
  insecureParam: [string, string] | null;
  stripped: string[];
  warnings: string[];
}

const SECURE_MODES = new Set<SslMode>(["require", "verify-ca", "verify-full"]);

const SECRET_LIKE =
  /pass(word|phrase)?|pwd|secret|token|credential|api[_-]?key|private[_-]?key|access[_-]?key/i;

const MODE_KEYS = new Set(["sslmode", "ssl-mode", "ssl_mode"]);

const FLAG_KEYS = new Set(["ssl", "tls", "secure", "usessl", "requiressl", "encrypt"]);

const INSECURE_KEYS = new Set([
  "insecure",
  "tls_insecure",
  "skip_verify",
  "sslinsecure",
  "trustallcertificates",
  "tlsallowinvalidcertificates",
  "tlsinsecure",
  "trustservercertificate",
  "trust_server_certificate",
]);

const VERIFY_KEYS = new Set([
  "verify",
  "ssl_verify",
  "sslverify",
  "verify_ssl",
  "verifyservercertificate",
  "verify_server_certificate",
  "sslverification",
  "ssl.verify.server",
]);

const FACTORY_KEYS = new Set(["sslfactory"]);

const TLS_KEYS = new Set([
  ...MODE_KEYS,
  ...FLAG_KEYS,
  ...INSECURE_KEYS,
  ...VERIFY_KEYS,
  ...FACTORY_KEYS,
]);

const TRUE_FLAGS = new Set(["true", "1", "yes", "on", "mandatory", "strict"]);
const FALSE_FLAGS = new Set(["false", "0", "no", "off", "disable", "disabled"]);

const RENAMES: Partial<Record<DatabaseKind, Record<string, string>>> = {
  mssql: {
    instancename: "instance",
    instance: "instance",
    integratedsecurity: "integrated_security",
    integrated_security: "integrated_security",
    applicationname: "application_name",
  },
};

const MODE_VALUES: Record<string, SslMode> = {
  disable: "disable",
  disabled: "disable",
  allow: "prefer",
  prefer: "prefer",
  preferred: "prefer",
  optional: "prefer",
  require: "require",
  required: "require",
  "verify-ca": "verify-ca",
  verify_ca: "verify-ca",
  "verify-full": "verify-full",
  verify_full: "verify-full",
  verify_identity: "verify-full",
  "verify-identity": "verify-full",
};

function flag(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (TRUE_FLAGS.has(normalized)) return true;
  if (FALSE_FLAGS.has(normalized)) return false;
  return null;
}

export function sslModeOf(value: string): SslMode | null {
  return MODE_VALUES[value.trim().toLowerCase()] ?? null;
}

interface Signals {
  mode: SslMode | null;
  tls: boolean | null;
  verifyOff: boolean;
  verifyOn: boolean;
}

function decisive(mode: SslMode | null): mode is SslMode {
  return mode !== null && mode !== "prefer";
}

function readSignals(facts: AdapterFacts, source: TransportSource): Signals {
  let paramMode: SslMode | null = null;
  let verifyOff = false;
  let verifyOn = false;
  let flags: Map<string, boolean> | null = null;
  const sourceParams = source.params;
  for (let i = 0; i < sourceParams.length; i++) {
    const [rawKey, value] = sourceParams[i];
    const key = rawKey.trim().toLowerCase();
    if (MODE_KEYS.has(key)) paramMode = sslModeOf(value) ?? paramMode;
    else if (INSECURE_KEYS.has(key)) {
      if (flag(value) === true) verifyOff = true;
    } else if (VERIFY_KEYS.has(key)) {
      const on = flag(value);
      if (on === false) verifyOff = true;
      else if (on === true) verifyOn = true;
    } else if (FACTORY_KEYS.has(key)) {
      if (/NonValidatingFactory/i.test(value)) verifyOff = true;
    } else if (FLAG_KEYS.has(key)) {
      const on = flag(value);
      if (on !== null) {
        if (!flags) flags = new Map();
        if (!flags.has(key)) flags.set(key, on);
      }
    }
  }
  let flagged: boolean | null = null;
  if (flags) {
    for (let i = 0; i < facts.flagKeys.length; i++) {
      const val = flags.get(facts.flagKeys[i]);
      if (val !== undefined) {
        flagged = val;
        break;
      }
    }
  }
  if (flagged === null) {
    flagged = source.urlScheme === "https" ? true : source.urlScheme === "http" ? false : null;
  }
  const mode = decisive(paramMode)
    ? paramMode
    : decisive(source.sslMode)
      ? source.sslMode
      : flagged === true
        ? verifyOn && facts.flagMode === "require"
          ? "verify-ca"
          : facts.flagMode
        : flagged === false
          ? "disable"
          : null;
  if (mode === "require") verifyOff = true;
  return { mode, tls: mode === null ? null : SECURE_MODES.has(mode), verifyOff, verifyOn };
}

function finalMode(signals: Signals): SslMode {
  if (signals.tls === null) return "prefer";
  if (!signals.tls) return "disable";
  if (signals.verifyOff) return "require";
  return signals.mode === "verify-ca" ? "verify-ca" : "verify-full";
}

function writeTls(
  facts: AdapterFacts,
  signals: Signals,
  sslMode: SslMode,
  params: Array<[string, string]>,
  warnings: string[],
) {
  const tls = signals.tls;
  if (facts.tlsWriter === "sslmode") params.push(["sslmode", sslMode]);
  else if (facts.tlsWriter === "secure" && tls !== null) params.push(["secure", tls ? "1" : "0"]);
  else if (facts.tlsWriter === "ssl" && tls !== null) params.push(["ssl", String(tls)]);
  else if (facts.tlsWriter === "mongo" && tls !== null) params.push(["tls", String(tls)]);
  if (tls && facts.tlsWriter === "none")
    warnings.push(`TLS aus der Quelle wird für ${facts.scheme} beim Import nicht übernommen.`);
}

export function resolveTransport(
  kind: DatabaseKind,
  source: TransportSource,
): ResolvedTransport | null {
  const facts = ADAPTERS[kind];
  if (!facts) return null;
  const signals = readSignals(facts, source);
  const sslMode = finalMode(signals);
  const renames = RENAMES[kind];
  const params: Array<[string, string]> = [];
  const stripped: string[] = [];
  const warnings: string[] = [];
  if (source.params.length > 0) {
    const seen = new Set<string>();
    for (let i = 0; i < source.params.length; i++) {
      const [rawKey, value] = source.params[i];
      const key = rawKey.trim();
      const lower = key.toLowerCase();
      if (TLS_KEYS.has(lower)) continue;
      if (SECRET_LIKE.test(key)) {
        stripped.push(key);
        continue;
      }
      const name = renames ? (renames[lower] ?? key) : key;
      const seenKey = name === key ? lower : name.toLowerCase();
      if (seen.has(seenKey)) continue;
      seen.add(seenKey);
      params.push([name, value]);
    }
  }
  writeTls(facts, signals, sslMode, params, warnings);
  const tls = signals.tls === true;
  const port =
    source.port ??
    (source.urlScheme === "https" && source.portFromUrl && tls
      ? facts.httpsUrlPort
      : tls
        ? facts.fieldTlsPort
        : facts.fieldPort);
  const enforced = signals.tls === true && facts.tlsWriter !== "none";
  return {
    scheme: facts.tlsWriter === "scheme" && tls ? facts.tlsScheme : facts.scheme,
    port,
    params,
    sslMode,
    intended: {
      tls: facts.tlsWriter === "none" ? null : signals.tls,
      verify: enforced ? !signals.verifyOff : null,
      port,
    },
    verifyOff: signals.verifyOff && facts.tlsWriter !== "sslmode",
    insecureParam: facts.insecureParam,
    stripped,
    warnings,
  };
}
