import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PRIVATE_IP =
  /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.])/g;
const PLACEHOLDER_IP =
  /^(?:10\.(?:0\.0|1\.0|2\.0)\.\d+|10\.20\.30\.40|10\.6\.6\.6|172\.17\.0\.\d+|192\.168\.1\.\d+)$/;

export const TERMS_FILE = join(homedir(), ".config", "l8db", "private-terms.txt");

export function parseTerms(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line && !line.startsWith("#"));
}

export function findPrivateData(text, terms) {
  const ips = (text.match(PRIVATE_IP) ?? []).filter((ip) => !PLACEHOLDER_IP.test(ip));
  const lower = text.toLowerCase();
  return [
    ...(ips.length ? ["private IP-Adresse"] : []),
    ...(terms.some((term) => lower.includes(term)) ? ["Begriff aus der privaten Sperrliste"] : []),
  ];
}

export function scanPatch(patch, terms) {
  const hits = [];
  let file = "Commit-Message";
  let line = 0;
  let inHunk = false;
  const add = (text, where) => {
    for (const reason of findPrivateData(text, terms)) hits.push(`${where}: ${reason}`);
  };
  for (const row of patch.split("\n")) {
    if (row.startsWith("commit ")) {
      file = `Commit-Message ${row.slice(7, 16)}`;
      inHunk = false;
    } else if (row.startsWith("diff --")) {
      file = row.replace(/^diff --\S+ (?:a\/.* b\/)?/, "");
      inHunk = false;
      if (findPrivateData(file, terms).length) add(file, "Dateiname");
    } else if (row.startsWith("@@")) {
      line = Number(row.match(/\+(\d+)/)?.[1] ?? 1);
      inHunk = true;
    } else if (inHunk) {
      if (/^ ?\+/.test(row)) add(row, `${file}:${line}`);
      if (!row.startsWith("-") && !row.startsWith(" -")) line += 1;
    } else if (file.startsWith("Commit-Message")) add(row, file);
  }
  return hits;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 1024 ** 3 });
}

function scanTree(terms) {
  const hits = [];
  for (const file of git("ls-files", "-z").split("\0").filter(Boolean)) {
    if (!existsSync(file)) continue;
    if (findPrivateData(file, terms).length) hits.push(`${file}: Dateiname`);
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "EISDIR") continue;
      throw error;
    }
    if (text.includes("\0") || !findPrivateData(text, terms).length) continue;
    text.split("\n").forEach((row, index) => {
      for (const reason of findPrivateData(row, terms))
        hits.push(`${file}:${index + 1}: ${reason}`);
    });
  }
  return hits;
}

function main([mode, ...revisions]) {
  const terms = existsSync(TERMS_FILE) ? parseTerms(readFileSync(TERMS_FILE, "utf8")) : [];
  const patchFlags = ["--no-color", "--no-ext-diff", "--no-renames", "-U0"];
  let hits;
  if (mode === "staged") hits = scanPatch(git("diff", "--cached", ...patchFlags), terms);
  else if (mode === "commits" && revisions.length)
    hits = scanPatch(
      git("log", "-p", "--cc", "--format=commit %H%n%B", ...patchFlags, ...revisions),
      terms,
    );
  else if (mode === "tree") hits = scanTree(terms);
  else throw new Error("Aufruf: private-data-check.mjs staged | commits <revisionen> | tree");
  if (!hits.length) return;
  console.error(
    "Gesperrt: Das Repo ist öffentlich und hier stehen vermutlich echte Firmendaten.\n",
  );
  for (const hit of hits.slice(0, 50)) console.error(`  ${hit}`);
  console.error("\nDurch Platzhalter ersetzen: 192.0.2.10, db.example.com, ORCL, SCOTT, ORDERS.");
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
