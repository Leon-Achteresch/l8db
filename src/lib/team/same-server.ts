export function sameTeamServer(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const key = (url: string | null | undefined) => {
    const text = (url ?? "").trim();
    try {
      const parsed = new URL(text);
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
      return text.replace(/\/+$/, "");
    }
  };
  return Boolean(a?.trim()) && key(a) === key(b);
}
