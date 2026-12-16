import { lineEnd, type SqlMarker } from "./markers";

export interface Token {
  upper: string;
  start: number;
  end: number;
}

export type BlockKind =
  | "BEGIN"
  | "DECLARE"
  | "SUBPROGRAM"
  | "PACKAGE"
  | "COMPOUND"
  | "IF"
  | "LOOP"
  | "CASE";

export interface Block {
  kind: BlockKind;
  token: Token;
}

export interface BlockPair {
  open: { start: number; end: number };
  close: { start: number; end: number };
}

const CLOSE_QUOTE: Record<string, string> = { "[": "]", "(": ")", "{": "}", "<": ">" };
const WORD = /[A-Za-z_$][\w$#]*/y;
const PUNCT = /:=|=>|<>|!=|\^=|~=|<=|>=|\|\||\.\./y;
const Q_QUOTE = /[nN]?[qQ]'(.)/y;

function isWordStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

export function tokenize(src: string, findings: SqlMarker[]): Token[] {
  const tokens: Token[] = [];
  const len = src.length;
  let i = 0;
  const error = (start: number, message: string) =>
    findings.push({
      start,
      end: Math.max(lineEnd(src, start), start + 1),
      message,
      severity: "error",
    });
  while (i < len) {
    const code = src.charCodeAt(i);
    if (code <= 32 || (code >= 160 && /\s/.test(src[i]))) {
      i++;
      continue;
    }
    if (code === 45 && src.charCodeAt(i + 1) === 45) {
      i = lineEnd(src, i);
      continue;
    }
    if (code === 47 && src.charCodeAt(i + 1) === 42) {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) error(i, "Kommentar wird nicht geschlossen");
      i = end < 0 ? len : end + 2;
      continue;
    }
    if (code === 113 || code === 81 || code === 110 || code === 78) {
      Q_QUOTE.lastIndex = i;
      const quoted = Q_QUOTE.exec(src);
      if (quoted) {
        const close = `${CLOSE_QUOTE[quoted[1]] ?? quoted[1]}'`;
        const end = src.indexOf(close, i + quoted[0].length);
        if (end < 0) error(i, "Zeichenkette wird nicht geschlossen");
        tokens.push({ upper: "'", start: i, end: end < 0 ? len : end + 2 });
        i = end < 0 ? len : end + 2;
        continue;
      }
    }
    if (code === 39 || code === 34) {
      const c = code === 39 ? "'" : '"';
      let j = i + 1;
      for (;;) {
        const end = src.indexOf(c, j);
        if (end < 0) {
          error(
            i,
            code === 39
              ? "Zeichenkette wird nicht geschlossen"
              : "Bezeichner wird nicht geschlossen",
          );
          j = len;
          break;
        }
        if (src.charCodeAt(end + 1) === code) j = end + 2;
        else {
          j = end + 1;
          break;
        }
      }
      tokens.push({ upper: c, start: i, end: j });
      i = j;
      continue;
    }
    let end: number;
    if (isWordStart(code)) {
      WORD.lastIndex = i;
      const match = WORD.exec(src);
      end = match ? i + match[0].length : i + 1;
    } else {
      PUNCT.lastIndex = i;
      const match = PUNCT.exec(src);
      end = match ? i + match[0].length : i + 1;
    }
    tokens.push({ upper: src.slice(i, end).toUpperCase(), start: i, end });
    i = end;
  }
  return tokens;
}
