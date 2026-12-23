export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function parseAttributes(source: string, start: number, end: number): Record<string, string> {
  const attributes: Record<string, string> = {};
  let i = start;
  while (i < end) {
    while (i < end && source.charCodeAt(i) <= 32) i++;
    if (i >= end) break;
    const keyStart = i;
    while (i < end) {
      const code = source.charCodeAt(i);
      if (code <= 32 || code === 61 || code === 47 || code === 62) break;
      i++;
    }
    const keyEnd = i;
    while (i < end && source.charCodeAt(i) <= 32) i++;
    if (i >= end || source.charCodeAt(i) !== 61) {
      while (i < end && source.charCodeAt(i) > 32) i++;
      continue;
    }
    i++;
    while (i < end && source.charCodeAt(i) <= 32) i++;
    if (i >= end) break;
    const quote = source.charCodeAt(i);
    if (quote !== 34 && quote !== 39) continue;
    i++;
    const valStart = i;
    const close = source.indexOf(quote === 34 ? '"' : "'", i);
    if (close < 0 || close >= end) break;
    if (keyEnd > keyStart) {
      const raw = source.slice(valStart, close);
      attributes[source.slice(keyStart, keyEnd)] =
        raw.indexOf("&") >= 0 ? decodeXmlEntities(raw) : raw;
    }
    i = close + 1;
  }
  return attributes;
}

function tagEnd(source: string, from: number): number {
  const len = source.length;
  let quote = 0;
  for (let index = from; index < len; index++) {
    const code = source.charCodeAt(index);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return index;
    }
  }
  return -1;
}

function declarationEnd(source: string, from: number): number {
  const len = source.length;
  let quote = 0;
  let depth = 0;
  for (let index = from; index < len; index++) {
    const code = source.charCodeAt(index);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 60 && source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      if (end < 0) return -1;
      index = end + 2;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 91) {
      depth++;
    } else if (code === 93) {
      depth = depth > 0 ? depth - 1 : 0;
    } else if (code === 62 && depth === 0) {
      return index;
    }
  }
  return -1;
}

function invalid(detail: string): Error {
  return new Error(`Ungültiges XML: ${detail}`);
}

function hasNonWhitespace(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (source.charCodeAt(i) > 32) return true;
  }
  return false;
}

export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: "#document", attributes: {}, children: [], text: "" };
  const stack: XmlElement[] = [root];
  let position = 0;
  const length = source.length;
  while (position < length) {
    const open = source.indexOf("<", position);
    const textEnd = open < 0 ? length : open;
    if (textEnd > position && stack.length > 1 && hasNonWhitespace(source, position, textEnd)) {
      const text = source.slice(position, textEnd);
      stack[stack.length - 1].text += text.indexOf("&") >= 0 ? decodeXmlEntities(text) : text;
    }
    if (open < 0) break;
    const nextCode = source.charCodeAt(open + 1);
    if (nextCode === 33) {
      if (source.startsWith("<!--", open)) {
        const end = source.indexOf("-->", open + 4);
        if (end < 0) throw invalid("Kommentar ist nicht geschlossen.");
        position = end + 3;
        continue;
      }
      if (source.startsWith("<![CDATA[", open)) {
        const end = source.indexOf("]]>", open + 9);
        if (end < 0) throw invalid("CDATA-Block ist nicht geschlossen.");
        if (stack.length > 1) stack[stack.length - 1].text += source.slice(open + 9, end);
        position = end + 3;
        continue;
      }
      const end = declarationEnd(source, open + 2);
      if (end < 0) throw invalid("Deklaration ist nicht geschlossen.");
      position = end + 1;
      continue;
    }
    if (nextCode === 63) {
      const end = source.indexOf("?>", open + 2);
      if (end < 0) throw invalid("Verarbeitungsanweisung ist nicht geschlossen.");
      position = end + 2;
      continue;
    }
    const close = tagEnd(source, open + 1);
    if (close < 0) throw invalid("Element ist nicht geschlossen.");
    position = close + 1;
    if (nextCode === 47) {
      let nameStart = open + 2;
      let nameEnd = close;
      while (nameStart < nameEnd && source.charCodeAt(nameStart) <= 32) nameStart++;
      while (nameEnd > nameStart && source.charCodeAt(nameEnd - 1) <= 32) nameEnd--;
      const name = source.slice(nameStart, nameEnd);
      const current = stack.pop();
      if (!current || current === root || current.name !== name) {
        throw invalid(`Unerwartetes </${name}>.`);
      }
      continue;
    }
    const selfClosing = close > open + 1 && source.charCodeAt(close - 1) === 47;
    const contentEnd = selfClosing ? close - 1 : close;
    let nameEnd = open + 1;
    let badName = false;
    while (nameEnd < contentEnd) {
      const c = source.charCodeAt(nameEnd);
      if (c <= 32) break;
      if (c === 60 || c === 34 || c === 39 || c === 61) badName = true;
      nameEnd++;
    }
    if (nameEnd === open + 1 || badName) throw invalid("Elementname fehlt.");
    const name = source.slice(open + 1, nameEnd);
    const element: XmlElement = {
      name,
      attributes: nameEnd < contentEnd ? parseAttributes(source, nameEnd, contentEnd) : {},
      children: [],
      text: "",
    };
    stack[stack.length - 1].children.push(element);
    if (!selfClosing) stack.push(element);
  }
  if (stack.length > 1) throw invalid(`<${stack[stack.length - 1].name}> ist nicht geschlossen.`);
  if (root.children.length === 0) throw invalid("Kein Wurzelelement gefunden.");
  return root;
}

export function childElement(element: XmlElement, name: string): XmlElement | undefined {
  const lower = name.toLowerCase();
  const children = element.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.name === name || child.name.toLowerCase() === lower) return child;
  }
  return undefined;
}

export function childText(element: XmlElement, name: string): string {
  return childElement(element, name)?.text.trim() ?? "";
}

export function findElements(element: XmlElement, name: string): XmlElement[] {
  const lower = name.toLowerCase();
  const found: XmlElement[] = [];
  const pending = [element];
  while (pending.length) {
    const current = pending.pop() as XmlElement;
    if (current !== element && (current.name === name || current.name.toLowerCase() === lower)) {
      found.push(current);
    }
    const children = current.children;
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  return found;
}

export function attribute(element: XmlElement, ...names: string[]): string {
  const attrs = element.attributes;
  let keys: string[] | undefined;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const direct = attrs[name];
    if (direct !== undefined) {
      const trimmed = direct.trim();
      if (trimmed) return trimmed;
    }
    keys ??= Object.keys(attrs);
    if (keys.length === 0) return "";
    const lower = name.toLowerCase();
    for (let k = 0; k < keys.length; k++) {
      const entry = keys[k];
      if (entry.length === lower.length && entry.toLowerCase() === lower) {
        const trimmed = attrs[entry].trim();
        if (trimmed) return trimmed;
        break;
      }
    }
  }
  return "";
}
