const tailPatterns = new Map<string, RegExp>();

function isSchemeChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 45 ||
    code === 46
  );
}

function isAsciiLetter(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

export function replaceSchemeUrls(
  text: string,
  rest: string,
  replace: (url: string) => string,
): string {
  let cursor = text.indexOf("://");
  if (cursor < 0) return text;
  let tailPattern = tailPatterns.get(rest);
  if (!tailPattern) {
    tailPattern = new RegExp(`^:\\/\\/${rest}`, "i");
    tailPatterns.set(rest, tailPattern);
  }
  let out = "";
  let emitted = 0;
  while (cursor >= 0) {
    let runStart = cursor;
    while (runStart > emitted && isSchemeChar(text.charCodeAt(runStart - 1))) runStart--;
    let schemeStart = -1;
    for (let i = runStart; i < cursor; i++) {
      if (isAsciiLetter(text.charCodeAt(i))) {
        schemeStart = i;
        break;
      }
    }
    if (schemeStart >= 0) {
      const tailMatch = tailPattern.exec(text.slice(cursor));
      if (tailMatch) {
        const end = cursor + tailMatch[0].length;
        out += text.slice(emitted, schemeStart);
        out += replace(text.slice(schemeStart, end));
        emitted = end;
        cursor = text.indexOf("://", emitted);
        continue;
      }
    }
    cursor = text.indexOf("://", cursor + 3);
  }
  if (emitted === 0) return text;
  return out + text.slice(emitted);
}
