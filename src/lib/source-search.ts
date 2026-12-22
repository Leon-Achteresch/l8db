import type { SourceLine, SourceMatch } from "@/lib/db";
import { packageOid } from "@/lib/plsql";

export interface SourceHit extends SourceLine {
  id: string;
  match: SourceMatch;
}

export interface SourceHitGroup {
  key: string;
  match: SourceMatch;
  count: number;
  hits: SourceHit[];
}

export interface TextPart {
  text: string;
  hit: boolean;
}

const HIT_LEAD = 24;

const TYPE_LABELS: Record<string, string> = {
  package: "Package",
  package_body: "Package Body",
  procedure: "Prozedur",
  function: "Funktion",
  routine: "Routine",
  trigger: "Trigger",
  type: "Type",
  type_body: "Type Body",
  view: "View",
  materialized_view: "Materialized View",
  java_source: "Java",
};

export function sourceTypeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

export function sourcePattern(term: string, regex?: RegExp): RegExp {
  if (regex) return new RegExp(regex.source, regex.flags.replace("g", "").concat("g"));
  return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

export function markText(text: string, pattern: RegExp): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const found of text.matchAll(pattern)) {
    if (!found[0]) continue;
    if (found.index > end) parts.push({ text: text.slice(end, found.index), hit: false });
    parts.push({ text: found[0], hit: true });
    end = found.index + found[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), hit: false });
  return parts;
}

export function centerHit(text: string, pattern: RegExp): string {
  const at = text.search(pattern);
  return at > HIT_LEAD * 2 ? `…${text.slice(at - HIT_LEAD)}` : text;
}

export function groupSourceHits(
  matches: SourceMatch[],
  regex: RegExp | undefined,
  limit: number,
): { groups: SourceHitGroup[]; hits: SourceHit[]; total: number; objects: number } {
  const groups: SourceHitGroup[] = [];
  const hits: SourceHit[] = [];
  let total = 0;
  let objects = 0;
  for (const match of matches) {
    const lines = regex ? match.lines.filter((line) => line.text.search(regex) >= 0) : match.lines;
    if (!lines.length) continue;
    total += lines.length;
    objects += 1;
    const room = limit - hits.length;
    if (room <= 0) continue;
    const key = `${match.object_type}:${match.oid}`;
    const shown = lines
      .slice(0, room)
      .map((line) => ({ ...line, id: `${key}:${line.line}`, match }));
    hits.push(...shown);
    groups.push({ key, match, count: lines.length, hits: shown });
  }
  return { groups, hits, total, objects };
}

export function locateSourceLine(definition: string, hit: SourceLine): number {
  const lines = definition.split("\n");
  if (lines[hit.line - 1]?.includes(hit.text)) return hit.line;
  let nearest = 0;
  lines.forEach((text, index) => {
    if (!text.includes(hit.text)) return;
    const line = index + 1;
    if (!nearest || Math.abs(line - hit.line) < Math.abs(nearest - hit.line)) nearest = line;
  });
  return nearest || Math.max(1, Math.min(hit.line, lines.length));
}

export function isViewSource(match: SourceMatch): boolean {
  return match.object_type === "view" || match.object_type === "materialized_view";
}

export function sourceTarget(match: SourceMatch, line: number) {
  const { schema, name, oid } = match;
  if (isViewSource(match))
    return {
      to: "/view-editor/$schema/$view",
      params: { schema, view: name },
      search: { line },
    } as const;
  if (match.object_type === "package" || match.object_type === "package_body") {
    const part = oid === packageOid(schema, name, "spec") ? "spec" : "body";
    return {
      to: "/packages/$schema/$name",
      params: { schema, name },
      search: { part, line },
    } as const;
  }
  if (match.object_type === "trigger" && match.table && match.table_schema === schema)
    return {
      to: "/triggers/$schema/$table/$trigger",
      params: { schema, table: match.table, trigger: name },
      search: { line },
    } as const;
  if (match.object_type === "procedure")
    return {
      to: "/procedures/$schema/$name",
      params: { schema, name },
      search: { oid, line },
    } as const;
  return {
    to: "/functions/$schema/$name",
    params: { schema, name },
    search: { oid, line },
  } as const;
}
