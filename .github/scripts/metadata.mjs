import { readFileSync } from "node:fs";

export const labels = JSON.parse(readFileSync(new URL("../labels.json", import.meta.url), "utf8"));

const areas = {
  "Table browser": "area:tables",
  "Query editor": "area:query",
  Connections: "area:connections",
  "Backend / providers": "area:providers",
  "Object storage": "area:storage",
  Extensions: "area:extensions",
  "Updater / releases": "area:releases",
  "UI / settings": "area:ui",
  Documentation: "area:docs",
  "CI / tooling": "area:ci",
};

export const tiers = ["low", "medium", "high", "critical"];

const pathRules = [
  [
    "critical",
    "Secrets, SSH, policy, or team sign-in",
    /^(src-tauri\/src\/(secrets|group_policy|team)[^/]*|src-tauri\/src\/(team_server|db\/ssh)\/|src\/lib\/(secrets|secret-|ssh\/|team\/))/,
  ],
  [
    "critical",
    "Updater, signing, or release pipeline",
    /^(src-tauri\/src\/updates\.rs$|src-tauri\/tauri\.conf\.json$|src-tauri\/capabilities\/|packaging\/|\.github\/(workflows\/(release|nightly-release)\.yml$|scripts\/(release|set-version|verify-release|package-release|nightly-release)))/,
  ],
  ["critical", "MCP permissions", /^src-tauri\/src\/mcp\//],
  [
    "high",
    "Database adapters or transfer",
    /^(src-tauri\/src\/db\/|src\/lib\/(db\/|transfer\/|schema-compare\/))/,
  ],
  ["high", "Persisted app storage", /^src\/lib\/(app-storage|connection-snapshot|window-sync)\./],
  [
    "high",
    "Dependencies or build configuration",
    /(^|\/)(package\.json|bun\.lock|Cargo\.toml|Cargo\.lock|vite\.config\.[^/]+|build\.rs)$/,
  ],
  ["high", "CI workflows", /^\.github\/(workflows|actions)\//],
  ["medium", "Rust backend", /^src-tauri\//],
  ["medium", "Frontend logic", /^src\/.*\.tsx?$/],
  ["medium", "Extensions or tooling", /^(packages\/|scripts\/|services\/|raycast\/|\.github\/)/],
];

const contentRules = [
  ["critical", "unsafe Rust", /\bunsafe\s*(\{|fn\b|impl\b)/, /\.rs$/],
  [
    "critical",
    "Possible committed secret",
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(ghp|gho|github_pat)_[A-Za-z0-9_]{20,}|\bAKIA[0-9A-Z]{16}\b/,
  ],
  [
    "high",
    "Destructive SQL",
    /\b(DROP\s+(TABLE|DATABASE|SCHEMA|USER)|TRUNCATE\s+TABLE|DELETE\s+FROM)\b/i,
  ],
  ["high", "Process spawning", /\b(Command::new|std_command)\s*\(|\bchild_process\b/],
  ["high", "Raw HTML or eval", /dangerouslySetInnerHTML|\beval\s*\(|new\s+Function\s*\(/],
  ["high", "Panicking Rust", /\.unwrap\(\)|\.expect\(|\bpanic!\(/, /\.rs$/],
  ["medium", "Tauri command surface", /#\[tauri::command\]|\binvoke\s*\(/],
];

const lowRisk =
  /(^docs\/|\.md$|^tests\/|(_tests|\.test|\.spec)\.[^/]+$|\.css$|^src\/routeTree\.gen\.ts$)/;

const raise = (tier, steps = 1) => tiers[Math.min(tiers.length - 1, tiers.indexOf(tier) + steps)];

function addedLines(patch = "") {
  return patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
}

export function riskAnalysis(pr, files) {
  const findings = new Map();
  const note = (tier, reason, path) => {
    const entry = findings.get(reason) ?? { tier, reason, files: [] };
    if (path && !entry.files.includes(path)) entry.files.push(path);
    findings.set(reason, entry);
  };
  for (const file of files) {
    const paths = [file.filename, file.previous_filename].filter(Boolean);
    if (paths.every((path) => lowRisk.test(path))) continue;
    const rule = pathRules.find(([, , pattern]) => paths.some((path) => pattern.test(path)));
    if (rule) note(rule[0], rule[1], file.filename);
    const added = addedLines(file.patch);
    for (const [tier, reason, pattern, only] of contentRules) {
      if ((!only || only.test(file.filename)) && pattern.test(added))
        note(tier, reason, file.filename);
    }
  }
  const changes = files
    .filter((file) => !/(^|\/)(bun\.lock|Cargo\.lock|routeTree\.gen\.ts)$/.test(file.filename))
    .reduce((total, file) => total + file.additions + file.deletions, 0);
  let tier = [...findings.values()].reduce(
    (max, entry) => (tiers.indexOf(entry.tier) > tiers.indexOf(max) ? entry.tier : max),
    "low",
  );
  if (changes >= 1000) {
    tier = raise(tier);
    note(tier, `Large change (${changes} lines)`);
  }
  if (/^\w+(\([^\r\n)]*\))?!:/.test(pr.title ?? "")) {
    if (tiers.indexOf(tier) < tiers.indexOf("high")) tier = "high";
    note("high", "Breaking change declared in the title");
  }
  const order = (entry) => -tiers.indexOf(entry.tier);
  return {
    tier,
    changes,
    findings: [...findings.values()].sort((a, b) => order(a) - order(b)),
  };
}

export const riskMarker = "<!-- l8db-risk -->";

export function riskComment({ tier, changes, findings }) {
  const rows = findings.slice(0, 10).map((entry) => {
    const shown = entry.files.slice(0, 3).map((path) => `\`${path}\``);
    const more = entry.files.length > 3 ? ` +${entry.files.length - 3}` : "";
    return `| ${entry.tier} | ${entry.reason} | ${shown.join(", ")}${more} |`;
  });
  return [
    riskMarker,
    `**Risk: ${tier}** · ${changes} changed lines`,
    "",
    ...(rows.length
      ? ["| Tier | Reason | Files |", "| --- | --- | --- |", ...rows]
      : ["Docs, tests, or styles only."]),
  ].join("\n");
}

const types = {
  fix: "bug",
  feat: "enhancement",
  docs: "documentation",
  perf: "performance",
  refactor: "refactor",
  test: "testing",
  build: "maintenance",
  ci: "maintenance",
  chore: "maintenance",
  style: "maintenance",
  revert: "maintenance",
};

function titleLabels(title = "") {
  const match = title.match(/^(\w+)(?:\([^\r\n)]*\))?(!)?:\s+\S/i);
  const result = new Set();
  if (match && Object.hasOwn(types, match[1].toLowerCase()))
    result.add(types[match[1].toLowerCase()]);
  if (match?.[2]) result.add("breaking-change");
  if (/^\[bug\]:?\s/i.test(title)) result.add("bug");
  if (/^\[feature\]:?\s/i.test(title)) result.add("enhancement");
  return result;
}

export function formField(body, heading) {
  const lines = (body ?? "").split(/\r?\n/);
  const start = lines.indexOf(`### ${heading}`);
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && /^#{1,6} /.test(line));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();
}

export function issueLabels(issue) {
  const result = titleLabels(issue.title);
  const area = formField(issue.body, "Area");
  if (Object.hasOwn(areas, area)) result.add(areas[area]);
  const platforms = { macOS: "os:macos", Windows: "os:windows", Linux: "os:linux" };
  const os = formField(issue.body, "OS");
  if (Object.hasOwn(platforms, os)) result.add(platforms[os]);
  return result;
}

export function pullRequestLabels(pr, files) {
  const result = titleLabels(pr.title);
  if (pr.user?.login === "dependabot[bot]") result.add("dependencies");
  result.add(`risk:${riskAnalysis(pr, files).tier}`);
  return result;
}

const legacyPullRequestLabel = (label) =>
  label.startsWith("area:") ||
  label.startsWith("size:") ||
  ["status:draft", "status:ready-for-review", "rust", "javascript", "github_actions"].includes(
    label,
  );

export function labelChanges(current, desired, managed) {
  const existing = new Set(current.map((label) => label.name));
  return {
    add: [...desired].filter((label) => !existing.has(label)),
    remove: [...existing].filter((label) => managed(label) && !desired.has(label)),
  };
}

export async function ensureLabels(github, repo) {
  const existing = await github.paginate(github.rest.issues.listLabelsForRepo, {
    ...repo,
    per_page: 100,
  });
  const names = new Set(existing.map((label) => label.name));
  for (const label of labels) {
    if (names.has(label.name)) continue;
    try {
      await github.rest.issues.createLabel({ ...repo, ...label });
    } catch (error) {
      if (
        error.status !== 422 ||
        !error.response?.data?.errors?.some((entry) => entry.code === "already_exists")
      ) {
        throw error;
      }
    }
  }
}

async function applyLabels(github, repo, issue, desired, managed) {
  const current = await github.paginate(github.rest.issues.listLabelsOnIssue, {
    ...repo,
    issue_number: issue.number,
    per_page: 100,
  });
  const changes = labelChanges(current, desired, managed);
  if (changes.add.length) {
    await github.rest.issues.addLabels({
      ...repo,
      issue_number: issue.number,
      labels: changes.add,
    });
  }
  for (const name of changes.remove) {
    try {
      await github.rest.issues.removeLabel({ ...repo, issue_number: issue.number, name });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
}

async function labelIssue(github, repo, issue, triage) {
  const desired = issueLabels(issue);
  if (triage && issue.state === "open") desired.add("status:needs-triage");
  await applyLabels(
    github,
    repo,
    issue,
    desired,
    (label) =>
      label.startsWith("area:") ||
      label.startsWith("os:") ||
      (label === "status:needs-triage" && issue.state === "closed"),
  );
}

async function labelPullRequest(github, repo, number, core) {
  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: number });
  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...repo,
    pull_number: number,
    per_page: 100,
  });
  if (files.length < pr.changed_files) {
    core.warning(`Skipping labels for PR #${number}: GitHub returned an incomplete file list.`);
    return;
  }
  await applyLabels(
    github,
    repo,
    pr,
    pullRequestLabels(pr, files),
    (label) => label.startsWith("risk:") || legacyPullRequestLabel(label),
  );
  if (pr.state === "open")
    await upsertRiskComment(github, repo, pr.number, riskAnalysis(pr, files));
}

async function upsertRiskComment(github, repo, number, analysis) {
  const body = riskComment(analysis);
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...repo,
    issue_number: number,
    per_page: 100,
  });
  const existing = comments.find(
    (comment) => comment.user?.type === "Bot" && comment.body?.startsWith(riskMarker),
  );
  if (existing?.body === body) return;
  if (existing) {
    await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
  } else {
    await github.rest.issues.createComment({ ...repo, issue_number: number, body });
  }
}

export async function run({ github, context, core }) {
  const repo = context.repo;
  await ensureLabels(github, repo);
  if (context.eventName === "issues") {
    const { data: issue } = await github.rest.issues.get({
      ...repo,
      issue_number: context.payload.issue.number,
    });
    await labelIssue(github, repo, issue, ["opened", "reopened"].includes(context.payload.action));
  } else if (context.eventName === "workflow_run") {
    const workflow = context.payload.workflow_run;
    if (
      workflow.event !== "pull_request" ||
      workflow.path.split("@")[0] !== ".github/workflows/pull-request-metadata.yml"
    )
      return;
    let prs = workflow.pull_requests;
    let associatedWithCommit = false;
    if (!prs.length) {
      prs = await github.paginate(github.rest.repos.listPullRequestsAssociatedWithCommit, {
        ...repo,
        commit_sha: workflow.head_sha,
        per_page: 100,
      });
      associatedWithCommit = prs.length > 0;
    }
    if (!prs.length) {
      prs = await github.paginate(github.rest.pulls.list, {
        ...repo,
        state: "all",
        head: `${workflow.head_repository.owner.login}:${workflow.head_branch}`,
        per_page: 100,
      });
    }
    for (const pr of prs) {
      const { data: current } = await github.rest.pulls.get({ ...repo, pull_number: pr.number });
      if (
        !workflow.pull_requests.length &&
        !associatedWithCommit &&
        ((current.head.repo &&
          current.head.repo.full_name !== workflow.head_repository.full_name) ||
          current.head.ref !== workflow.head_branch)
      )
        continue;
      await labelPullRequest(github, repo, current.number, core);
    }
  } else if (
    context.eventName === "workflow_dispatch" &&
    [true, "true"].includes(context.payload.inputs?.backfill)
  ) {
    const issues = await github.paginate(github.rest.issues.listForRepo, {
      ...repo,
      state: "open",
      per_page: 100,
    });
    for (const issue of issues) {
      if (issue.pull_request) await labelPullRequest(github, repo, issue.number, core);
      else await labelIssue(github, repo, issue, false);
    }
  }
}
