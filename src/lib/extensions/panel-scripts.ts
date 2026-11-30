const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi;
const RUNTIME = '<script src="/extension-panel-runtime.js"></script>';

export function splitPanelScripts(html: string): { html: string; scripts: string[] } {
  const scripts: string[] = [];
  const stripped = html.replace(INLINE_SCRIPT, (_, code: string) => {
    if (code.trim()) scripts.push(code);
    return "";
  });
  if (!scripts.length) return { html: stripped, scripts };
  const withRuntime = /<\/body\s*>/i.test(stripped)
    ? stripped.replace(/<\/body\s*>/i, `${RUNTIME}</body>`)
    : `${stripped}${RUNTIME}`;
  return { html: withRuntime, scripts };
}
