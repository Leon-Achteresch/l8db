const SCRIPT =
  /<!--[\s\S]*?(?:-->|$)|<script(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi;
const ATTRIBUTE = /([^\s/"'=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const CLASSIC_TYPE =
  /^(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i;
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'">`;
const RUNTIME = "/extension-panel-runtime.js";

export function panelSrcDoc(html: string): string {
  const scripts: string[] = [];
  const stripped = html.replace(SCRIPT, (tag, attributes: string | undefined, code: string) => {
    if (attributes === undefined) return tag;
    let type: string | undefined;
    for (const [, name, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(ATTRIBUTE)) {
      if (name.toLowerCase() === "src") return tag;
      if (name.toLowerCase() === "type" && type === undefined)
        type = (doubleQuoted ?? singleQuoted ?? unquoted ?? "").trim();
    }
    if (type && !CLASSIC_TYPE.test(type)) return tag;
    if (code.trim()) scripts.push(code);
    return "";
  });
  const doctype = /^\s*<!doctype\s+html\s*>/i.exec(stripped)?.[0] ?? "";
  const document = `${doctype}${CSP}<script src="${RUNTIME}"></script>${stripped.slice(doctype.length)}`;
  if (!scripts.length) return document;
  const payload = JSON.stringify(scripts).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `${document}<script src="${RUNTIME}" data-scripts="${payload}"></script>`;
}
