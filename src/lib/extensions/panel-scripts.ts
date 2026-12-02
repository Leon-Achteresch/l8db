const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi;
const CSP = `<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; frame-src 'none'; worker-src 'none'; img-src 'self' data: blob:; media-src 'self' data: blob:">`;

export function panelSrcDoc(html: string): string {
  const scripts: string[] = [];
  const stripped = html.replace(INLINE_SCRIPT, (_, code: string) => {
    if (code.trim()) scripts.push(code);
    return "";
  });
  const doctype = /^\s*<!doctype\s+html\s*>/i.exec(stripped)?.[0] ?? "";
  const document = doctype + CSP + stripped.slice(doctype.length);
  if (!scripts.length) return document;
  const payload = JSON.stringify(scripts).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `${document}<script src="/extension-panel-runtime.js" data-scripts="${payload}"></script>`;
}
