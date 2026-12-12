import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

export const REPOSITORY = "Leon-Achteresch/l8db";
export const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const CANARY_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-canary\.([1-9]\d*)$/;

export function compareVersions(left, right) {
  assert(VERSION_PATTERN.test(left) && VERSION_PATTERN.test(right), "Invalid stable version");
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

export function compareReleases(left, right) {
  assert(
    [left, right].every((version) => VERSION_PATTERN.test(version) || CANARY_PATTERN.test(version)),
    "Invalid release version",
  );
  const [leftCore, leftCanary] = left.split("-canary.");
  const [rightCore, rightCanary] = right.split("-canary.");
  const core = compareVersions(leftCore, rightCore);
  if (core || leftCanary === rightCanary) return core;
  if (leftCanary === undefined) return 1;
  if (rightCanary === undefined) return -1;
  return Math.sign(Number(leftCanary) - Number(rightCanary));
}

export function nextVersion(current, latest, bump = "patch") {
  assert(VERSION_PATTERN.test(current), "Invalid source version");
  assert(["patch", "minor", "major"].includes(bump), "Invalid release bump");
  const base = latest && compareVersions(latest, current) > 0 ? latest : current;
  if (bump === "patch" && latest && compareVersions(current, latest) > 0) return current;
  const parts = base.split(".").map(BigInt);
  const index = { major: 0, minor: 1, patch: 2 }[bump];
  parts[index] += 1n;
  for (let next = index + 1; next < 3; next++) parts[next] = 0n;
  return parts.join(".");
}

export function semanticBump(messages, version) {
  let bump = null;
  for (const message of messages) {
    const match = message.match(/^([a-z]+)(\([^)]*\))?(!)?:/);
    if (match?.[3] || /^BREAKING[ -]CHANGE:/m.test(message))
      return version.startsWith("0.") ? "minor" : "major";
    if (match?.[1] === "feat") bump = "minor";
    else if (!bump && ["fix", "perf"].includes(match?.[1])) bump = "patch";
  }
  return bump;
}

export function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
}

const REWRITTEN = JSON.parse(
  readFileSync(new URL("../rewritten-commits.json", import.meta.url), "utf8"),
);

function exists(commit) {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function tagCommit(tag) {
  const rewritten = REWRITTEN[git("rev-parse", `${tag}^{commit}`)];
  return rewritten && exists(rewritten) ? rewritten : tag;
}

const BUILD_NEUTRAL = [
  /^\.github\/scripts\/(?!set-version\.mjs$|build-snapshot\.mjs$)/,
  /^\.github\/RELEASING\.md$/,
  /^\.claude\//,
  /^docs\//,
  /^tests\//,
];

export function buildNeutral(files) {
  return files.every((file) => BUILD_NEUTRAL.some((pattern) => pattern.test(file)));
}

export function buildEquivalent(from, to) {
  if (from === to) return true;
  try {
    return buildNeutral(git("diff", "--name-only", from, to).split("\n").filter(Boolean));
  } catch {
    return false;
  }
}

export function gh(...args) {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
}

export function api(route) {
  return JSON.parse(gh("api", route));
}

export function releases(channel = "stable") {
  const canary = channel === "canary";
  return JSON.parse(gh("api", "--paginate", "--slurp", `repos/${REPOSITORY}/releases?per_page=100`))
    .flat()
    .filter(
      (release) =>
        release.tag_name.startsWith("v") &&
        (canary ? CANARY_PATTERN : VERSION_PATTERN).test(release.tag_name.slice(1)) &&
        release.prerelease === canary,
    );
}

export function newestRelease(all) {
  return all
    .filter((release) => !release.draft)
    .sort((a, b) => compareReleases(b.tag_name.slice(1), a.tag_name.slice(1)))[0];
}

export function outputs(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  for (const [key, value] of Object.entries(values)) {
    const delimiter = randomUUID();
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${key}<<${delimiter}\n${String(value)}\n${delimiter}\n`,
    );
  }
}
