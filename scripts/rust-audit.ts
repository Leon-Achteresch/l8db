type Finding = { file: string; line: number; rule: string; severity: string; message: string };

export function addedLines(diff: string) {
  const added = new Map<string, Set<number>>();
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice(6) : "";
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || !file) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    const lines = added.get(file) ?? new Set<number>();
    for (let n = start; n < start + count; n++) lines.add(n);
    added.set(file, lines);
  }
  return added;
}

export function newFindings(
  findings: Finding[],
  added: Map<string, Set<number>>,
  untracked: Set<string>,
  root: string,
) {
  return findings.filter((f) => {
    const path = `${root}/${f.file}`;
    return untracked.has(path) || (added.get(path)?.has(f.line) ?? false);
  });
}

async function run(cmd: string[]) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { stdout, stderr, code: await proc.exited };
}

if (import.meta.main) {
  const root = "src-tauri";
  if (!Bun.which("ohmyrust")) {
    console.error("ohmyrust fehlt: cargo install ohmyrust --locked");
    process.exit(2);
  }
  const audit = await run([
    "ohmyrust",
    "audit",
    "--cwd",
    root,
    "--changed",
    "--exclude",
    "vendor",
    "--json",
  ]);
  if (!audit.stdout.trim()) {
    console.error(audit.stderr || "ohmyrust audit lieferte keine Ausgabe");
    process.exit(2);
  }
  const report = JSON.parse(audit.stdout) as { findings?: Finding[] };
  const diff = await run(["git", "diff", "-U0", "HEAD", "--", root]);
  const others = await run(["git", "ls-files", "--others", "--exclude-standard", "--", root]);
  const untracked = new Set(others.stdout.split("\n").filter(Boolean));
  const found = newFindings(report.findings ?? [], addedLines(diff.stdout), untracked, root);
  for (const f of found)
    console.log(`${f.severity.toUpperCase()} ${root}/${f.file}:${f.line} ${f.rule} ${f.message}`);
  const errors = found.filter((f) => f.severity === "error").length;
  console.log(
    `ohmyrust: ${errors} Fehler, ${found.length - errors} Warnungen in geänderten Zeilen`,
  );
  process.exitCode = errors ? 1 : 0;
}
