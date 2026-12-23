export interface SearchMask {
  readonly letters: number;
  readonly starts: number;
}

const DIGIT = 1 << 26;
const UNDERSCORE = 1 << 27;
const OTHER = 1 << 28;
const ANY = -1;

function bitOf(code: number): number {
  if (code >= 97 && code <= 122) return 1 << (code - 97);
  if (code >= 48 && code <= 57) return DIGIT;
  return code === 95 ? UNDERSCORE : OTHER;
}

export function letterBits(lower: string): number {
  let bits = 0;
  for (let i = 0; i < lower.length; i++) bits |= bitOf(lower.charCodeAt(i));
  return bits;
}

export function searchMask(text: string): SearchMask {
  let letters = 0;
  let starts = 0;
  let previousAlnum = false;
  let previousLower = false;
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 128) return { letters: letterBits(text.toLowerCase()), starts: ANY };
    const upper = code >= 65 && code <= 90;
    if (upper) code += 32;
    const bit = bitOf(code);
    letters |= bit;
    if (!previousAlnum || (previousLower && upper)) starts |= bit;
    previousLower = !upper && code >= 97 && code <= 122;
    previousAlnum = code >= 97 ? code <= 122 : code >= 48 && code <= 57;
  }
  return { letters, starts };
}
