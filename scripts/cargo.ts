import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve, win32 } from "node:path";

const PERL = {
  name: "strawberry-perl-5.42.3.2",
  url: "https://github.com/StrawberryPerl/Perl-Dist-Strawberry/releases/download/SP_54232_64bit/strawberry-perl-5.42.3.2-64bit-portable.zip",
  sha256: "102f1c85d0b12e3e03931e07bf755a12d556726fac2f1a5f18f64f09f74f1cca",
  content: "perl/*",
  program: "perl/bin/perl.exe",
};

const PARALLEL_NMAKE = {
  name: "jom-1.1.7",
  url: "https://download.qt.io/official_releases/jom/jom_1_1_7.zip",
  sha256: "4c8af345586a9a08fbfd2f613fcac748226d91a75627aa3581b297dd513046fe",
  content: "jom.exe",
  program: "nmake.exe",
};

export function toolsetFallback(compilers: string[], libraries: string[]) {
  const version = (toolset: string) => win32.basename(toolset);
  const newest = (toolsets: string[]) =>
    toolsets.toSorted((a, b) => Bun.semver.order(version(b), version(a))).at(0);
  const complete = newest(compilers.filter((toolset) => libraries.includes(toolset)));
  const broken = newest(compilers.filter((toolset) => !libraries.includes(toolset)));
  if (!complete || !broken) return undefined;
  return Bun.semver.order(version(broken), version(complete)) < 0 ? undefined : complete;
}

function toolsetsWith(file: string) {
  const folders = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(dir, entry.name))
      : [];
  return [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter((root) => root !== undefined)
    .flatMap((root) => folders(join(root, "Microsoft Visual Studio")))
    .flatMap(folders)
    .flatMap((edition) => folders(join(edition, "VC/Tools/MSVC")))
    .filter((toolset) => existsSync(join(toolset, file)));
}

function compilerEnvironment(toolset: string): NodeJS.ProcessEnv {
  const setup = join(toolset, "../../../Auxiliary/Build/vcvars64.bat");
  const command = `"call "${setup}" -vcvars_ver=${win32.basename(toolset)} >nul 2>nul && set"`;
  const result = Bun.spawnSync(["cmd", "/d", "/u", "/s", "/c", command], {
    windowsVerbatimArguments: true,
  });
  if (!result.success) throw new Error(`${setup} ist fehlgeschlagen.`);
  return Object.fromEntries(
    result.stdout
      .toString("utf16le")
      .split(/\r?\n/)
      .filter((line) => line.indexOf("=") > 0)
      .map((line) => line.split(/=(.*)/s, 2))
      .map(([name, value]) => [name.toUpperCase(), value]),
  );
}

async function download({ name, url, sha256, content, program }: typeof PERL) {
  const home = join(process.env.LOCALAPPDATA ?? "", "l8db-dev", name);
  const file = join(home, program);
  if (existsSync(file)) return file;
  console.error(`Lade ${name} für den OpenSSL-Build (einmalig).`);
  const staging = `${home}-${process.pid}`;
  const zip = join(staging, "download.zip");
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const archive = new Uint8Array(await response.arrayBuffer());
    if (createHash("sha256").update(archive).digest("hex") !== sha256)
      throw new Error("Die Prüfsumme stimmt nicht.");
    await mkdir(staging, { recursive: true });
    await Bun.write(zip, archive);
    const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe");
    const unpacked = Bun.spawnSync([tar, "-xf", zip, "-C", staging, content]);
    if (!unpacked.success) throw new Error(unpacked.stderr.toString());
    await rm(zip);
    if (!existsSync(join(staging, program)))
      await rename(join(staging, content), join(staging, program));
    await rename(staging, home).catch((error) => {
      if (!existsSync(file)) throw error;
    });
    return file;
  } catch (error) {
    console.error(`${name} fehlt, cargo läuft ohne: ${error}`);
    return undefined;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function windowsEnvironment() {
  const toolset = toolsetFallback(
    toolsetsWith("bin/Hostx64/x64/cl.exe"),
    toolsetsWith("lib/x64/msvcrt.lib"),
  );
  const env = toolset ? compilerEnvironment(toolset) : { ...process.env };
  const nmake = toolset && (await download(PARALLEL_NMAKE));
  if (nmake) {
    env.PATH = `${dirname(nmake)};${env.PATH}`;
    env.CL = `${env.CL ?? ""} /FS`;
  }
  const system = "C:\\Strawberry\\perl\\bin\\perl.exe";
  env.PERL ??= existsSync(system) ? system : await download(PERL);
  return env;
}

if (import.meta.main) {
  const child = Bun.spawn(["cargo", ...process.argv.slice(2)], {
    cwd: resolve(import.meta.dirname, "../src-tauri"),
    env: process.platform === "win32" ? await windowsEnvironment() : process.env,
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exitCode = await child.exited;
}
