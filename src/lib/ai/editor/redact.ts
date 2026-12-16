const MASK = "***";

function isUrlStop(code: number): boolean {
  return (
    code <= 32 ||
    code === 47 ||
    code === 63 ||
    code === 35 ||
    code === 39 ||
    code === 34 ||
    code === 60 ||
    code === 62 ||
    code === 96
  );
}

function redactUrlCredentials(text: string): string {
  let index = text.indexOf("://");
  if (index < 0) return text;
  const len = text.length;
  let out = "";
  let last = 0;
  while (index >= 0) {
    const start = index + 3;
    let end = start;
    let at = -1;
    let colon = -1;
    while (end < len) {
      const code = text.charCodeAt(end);
      if (isUrlStop(code)) break;
      if (code === 64) at = end;
      else if (code === 58 && colon < 0) colon = end;
      end++;
    }
    if (at > start && colon >= start && colon < at - 1) {
      out += `${text.slice(last, colon + 1)}${MASK}`;
      last = at;
    }
    index = text.indexOf("://", Math.max(end, start));
  }
  return last === 0 ? text : out + text.slice(last);
}

const KEY_TOKEN_BASES = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "clientsecret",
  "client_secret",
  "client-secret",
  "secretkey",
  "secret_key",
  "secret-key",
  "token",
  "accesstoken",
  "access_token",
  "access-token",
  "refreshtoken",
  "refresh_token",
  "refresh-token",
  "authtoken",
  "auth_token",
  "auth-token",
  "apikey",
  "api_key",
  "api-key",
];
const KEY_TOKENS = new Set<string>([
  ...KEY_TOKEN_BASES,
  ...KEY_TOKEN_BASES.map((name) => `x-${name}`),
]);

const TRIGGERS =
  /password|passwd|pwd|secret|token|apikey|api[_-]key|private key|authorization|bearer|identified|sk-|akia|asia|gh[pousr]_|github_pat_|xox[abprs]-|aiza|glpat-|eyj/g;

const NAMED_TRIGGERS = new Set(["private key", "authorization", "bearer", "identified"]);

const KEY_TRIGGERS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "api-key",
]);

function isWsCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

interface TriggerScan {
  keys: number[];
  found: Set<string>;
}

function scanTriggers(lower: string): TriggerScan {
  const keys: number[] = [];
  const found = new Set<string>();
  const len = lower.length;
  TRIGGERS.lastIndex = 0;
  let match = TRIGGERS.exec(lower);
  while (match) {
    const word = match[0];
    if (KEY_TRIGGERS.has(word)) {
      keys.push(match.index);
      if (word === "password") {
        const after = match.index + 8;
        if (after < len && isWsCode(lower.charCodeAt(after))) found.add(word);
      }
    } else found.add(NAMED_TRIGGERS.has(word) ? word : "shape");
    match = TRIGGERS.exec(lower);
  }
  return { keys, found };
}

const QUOTED_VALUE = /["']?\s*(?::=|=|:)\s*("(?:[^"\\\n]|\\.){0,1000}"|'(?:[^'\n]|''){0,1000}')/y;

const COLON_VALUE = /[ \t]*:[ \t]+([^\s"'][^\r\n]{0,500})/y;

function isPlainStop(code: number): boolean {
  return (
    isWsCode(code) ||
    code === 59 ||
    code === 44 ||
    code === 38 ||
    code === 34 ||
    code === 39 ||
    code === 125 ||
    code === 93
  );
}

function isPlainFirstDisallowed(code: number): boolean {
  return isPlainStop(code) || code === 36 || code === 58 || code === 63 || code === 64;
}

function isKeyChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 45
  );
}

function atLineStart(text: string, index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const ch = text.charCodeAt(cursor);
    if (ch === 10 || ch === 13) return true;
    if (ch !== 32 && ch !== 9) return false;
  }
  return true;
}

function mightStartQuotedValue(text: string, from: number, len: number): boolean {
  let cursor = from;
  if (cursor < len) {
    const c = text.charCodeAt(cursor);
    if (c === 34 || c === 39) cursor++;
  }
  while (cursor < len && isWsCode(text.charCodeAt(cursor))) cursor++;
  if (cursor >= len) return false;
  const op = text.charCodeAt(cursor);
  if (op === 58) {
    cursor++;
    if (cursor < len && text.charCodeAt(cursor) === 61) cursor++;
  } else if (op === 61) {
    cursor++;
  } else {
    return false;
  }
  while (cursor < len && isWsCode(text.charCodeAt(cursor))) cursor++;
  if (cursor >= len) return false;
  const quote = text.charCodeAt(cursor);
  return quote === 34 || quote === 39;
}

function redactKeyValues(text: string, lower: string, positions: number[]): string {
  const edits: { start: number; end: number; value: string }[] = [];
  const len = text.length;
  let scannedTo = 0;
  let prevStart = -1;
  let sorted = true;
  for (let p = 0; p < positions.length; p++) {
    const found = positions[p];
    if (found < scannedTo) continue;
    let start = found;
    while (start > 0 && isKeyChar(lower.charCodeAt(start - 1))) start--;
    let end = found;
    while (end < len && isKeyChar(lower.charCodeAt(end))) end++;
    scannedTo = end;
    if (!KEY_TOKENS.has(lower.slice(start, end))) continue;
    if (end >= len) continue;
    if (mightStartQuotedValue(text, end, len)) {
      QUOTED_VALUE.lastIndex = end;
      const quoted = QUOTED_VALUE.exec(text);
      if (quoted) {
        const value = quoted[1];
        const valueStart = QUOTED_VALUE.lastIndex - value.length;
        if (valueStart < prevStart) sorted = false;
        prevStart = valueStart;
        edits.push({ start: valueStart, end: QUOTED_VALUE.lastIndex, value: maskQuoted(value) });
        continue;
      }
    }
    const nextCode = text.charCodeAt(end);
    if (nextCode === 61 && end + 1 < len) {
      const valStart = end + 1;
      const firstCode = text.charCodeAt(valStart);
      if (!isPlainFirstDisallowed(firstCode)) {
        let valEnd = valStart + 1;
        const limit = Math.min(valStart + 501, len);
        while (valEnd < limit && !isPlainStop(text.charCodeAt(valEnd))) valEnd++;
        if (valStart < prevStart) sorted = false;
        prevStart = valStart;
        edits.push({ start: valStart, end: valEnd, value: MASK });
        continue;
      }
    }
    if (nextCode !== 58 && nextCode !== 32 && nextCode !== 9) continue;
    if (!atLineStart(text, start)) continue;
    COLON_VALUE.lastIndex = end;
    const colon = COLON_VALUE.exec(text);
    if (colon) {
      const valStart = COLON_VALUE.lastIndex - colon[1].length;
      if (valStart < prevStart) sorted = false;
      prevStart = valStart;
      edits.push({
        start: valStart,
        end: COLON_VALUE.lastIndex,
        value: MASK,
      });
    }
  }
  if (edits.length === 0) return text;
  if (!sorted) edits.sort((a, b) => a.start - b.start);
  let out = "";
  let last = 0;
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (edit.start < last) continue;
    out += text.slice(last, edit.start) + edit.value;
    last = edit.end;
  }
  return out + text.slice(last);
}

const IDENTIFIED_BY =
  /(\bIDENTIFIED\s+(?:WITH\s+[\w$]+\s+)?BY\s+(?:PASSWORD\s+)?)('(?:[^'\n]|''){0,1000}'|"[^"\n]{0,1000}"|[^\s;'"]{1,500})/gi;

const PASSWORD_LITERAL = /(\bPASSWORD\s+)('(?:[^'\n]|''){0,1000}'|"[^"\n]{0,1000}")/gi;

const AUTH_HEADER =
  /(\bAuthorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token|Digest)\s+)([A-Za-z0-9._~+/=-]{1,4000})/gi;

const BEARER = /(\bBearer\s+)([A-Za-z0-9._~+/-]{12,4000}=*)/g;

const KEY_SHAPES: RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{10,}/g,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

const PRIVATE_KEY =
  /-----BEGIN ([A-Z ]{0,40})PRIVATE KEY-----[\s\S]{0,20000}?-----END \1PRIVATE KEY-----/g;

function maskQuoted(value: string): string {
  const quote = value[0];
  return quote === "'" || quote === '"' ? `${quote}${MASK}${quote}` : MASK;
}

export function redactSecrets(text: string): string {
  if (!text) return text;
  let out = redactUrlCredentials(text);
  const lower = out.toLowerCase();
  const { keys, found } = scanTriggers(lower);
  if (found.size === 0 && keys.length === 0) return out;
  if (keys.length) out = redactKeyValues(out, lower, keys);
  if (found.has("private key"))
    out = out.replace(
      PRIVATE_KEY,
      (_match, kind: string) =>
        `-----BEGIN ${kind}PRIVATE KEY-----${MASK}-----END ${kind}PRIVATE KEY-----`,
    );
  if (found.has("authorization"))
    out = out.replace(AUTH_HEADER, (_match, head: string) => `${head}${MASK}`);
  if (found.has("bearer")) out = out.replace(BEARER, (_match, head: string) => `${head}${MASK}`);
  if (found.has("identified"))
    out = out.replace(
      IDENTIFIED_BY,
      (_match, head: string, value: string) => `${head}${maskQuoted(value)}`,
    );
  if (found.has("password"))
    out = out.replace(
      PASSWORD_LITERAL,
      (_match, head: string, value: string) => `${head}${maskQuoted(value)}`,
    );
  if (found.has("shape")) for (const pattern of KEY_SHAPES) out = out.replace(pattern, MASK);
  return out;
}
