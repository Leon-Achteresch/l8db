import { dlopen, FFIType } from "bun:ffi";
import { appendFile, mkdir } from "node:fs/promises";
import { arch, cpus, release, totalmem } from "node:os";
import { resolve } from "node:path";
import {
  type CpuCalibration,
  calibratedCpuRate,
  combineFileRuns,
  confirmedFailures,
  executedTestCount,
  type FileRun,
  fileBudgets,
  medianResources,
  normalizeProcessResources,
  testNamePattern,
  testOutcomes,
} from "./performance-report";

const SUITES = {
  core: [
    "tests/perf-elk-worker.test.ts",
    "tests/perf-csv-development.test.ts",
    "tests/perf-number-display.test.ts",
    "tests/perf-low-end.test.ts",
    "tests/perf-sql-file-encoding.test.ts",
    "tests/perf-binary-utf8.test.ts",
    "tests/perf-table-server-output.test.ts",
    "tests/perf-staged-edits.test.ts",
    "tests/perf-saved-query-origin.test.ts",
    "tests/perf-postgres-array-editor.test.ts",
    "tests/perf-procedure-run.test.ts",
    "tests/perf-sql-filter-list-import.test.tsx",
    "tests/perf-keyword-filter-hint.test.ts",
    "tests/perf-schema-report.test.ts",
    "tests/perf-column-filters.test.ts",
    "tests/perf-query-result-timing.test.ts",
    "tests/perf-query-row-limit.test.ts",
    "tests/perf-query-check.test.ts",
    "tests/perf-index-roles.test.tsx",
    "tests/perf-csv-validation.test.ts",
    "tests/perf-budget.test.ts",
    "tests/perf-definition-merge.test.ts",
    "tests/perf-extension-editor.test.ts",
    "tests/query-client.test.ts",
    "tests/query-cache-budget.test.ts",
    "tests/perf-query-cache.test.ts",
    "tests/perf-schema-object-loading.test.ts",
    "tests/virtual-row-model.test.ts",
    "tests/perf-virtual-row-model.test.ts",
    "tests/perf-rows-window.test.ts",
    "tests/perf-query-history-format.test.ts",
    "tests/perf-script-result-list.test.ts",
    "tests/perf-s3-object-preview.test.ts",
    "tests/perf-home-activity.test.ts",
    "tests/perf-home-atlas.test.ts",
    "tests/perf-result-compare.test.ts",
    "tests/perf-query-qol.test.ts",
    "tests/perf-workbench-qol.test.ts",
    "tests/supabase-studio-redesign.test.ts",
    "tests/perf-history-modal-boundary.test.ts",
    "tests/perf-ai-persist.test.ts",
    "tests/perf-ai-context-map.test.ts",
    "tests/perf-ai-spend.test.ts",
    "tests/perf-shortcut-hints.test.ts",
    "tests/perf-app-menu.test.ts",
    "tests/perf-row-insert-script.test.ts",
    "tests/perf-virtual-item-measurement.test.ts",
    "tests/observe-virtual-scroll-rect.test.ts",
    "tests/perf-grid-window-range.test.ts",
    "tests/perf-column-slots.test.ts",
    "tests/perf-grid-style.test.ts",
    "tests/perf-grid-edge-fade.test.ts",
    "tests/perf-fresh-element-scroll.test.ts",
    "tests/perf-app-requests.test.ts",
    "tests/perf-query-statement-outline.test.ts",
    "tests/perf-plsql-members.test.ts",
    "tests/perf-sql-intellisense.test.ts",
    "tests/perf-tab-state.test.ts",
    "tests/perf-shared-tabs.test.ts",
    "tests/perf-split-groups.test.ts",
    "tests/perf-tab-groups.test.ts",
    "tests/perf-dml-preview.test.ts",
    "tests/perf-dml-preview-cancel.test.ts",
    "tests/perf-multi-target.test.ts",
    "tests/perf-multi-target-script.test.ts",
    "tests/perf-usage-statistics.test.ts",
    "tests/perf-usage-statistics-view.test.ts",
    "tests/perf-live-monitor.test.ts",
    "tests/perf-dashboard-bi.test.ts",
    "tests/perf-dashboard-sources.test.ts",
    "tests/perf-versioning-pipeline.test.ts",
    "tests/perf-versioning-ledger.test.ts",
    "tests/perf-versioning-drift.test.ts",
    "tests/perf-versioning-review.test.ts",
    "tests/perf-sync.test.ts",
    "tests/perf-invalid-objects.test.ts",
    "tests/perf-schema-compare.test.ts",
    "tests/perf-nav-morph.test.ts",
    "tests/perf-transfer-cinematic.test.ts",
    "tests/perf-seasonal.test.ts",
    "tests/perf-secret-save.test.ts",
    "tests/perf-organization-policy.test.ts",
    "tests/organization-extension-rpc.test.ts",
    "tests/perf-connection-import.test.ts",
    "tests/perf-connection-import-datagrip.test.ts",
    "tests/abandoned-jobs.test.ts",
    "tests/perf-filter-bar.test.ts",
    "tests/perf-blog-suggestions.test.ts",
    "tests/perf-usage-consent.test.ts",
    "tests/perf-telemetry-samplers.test.ts",
    "tests/performance-report.test.ts",
    "tests/perf-app-storage.test.ts",
    "tests/perf-storage-usage.test.ts",
    "tests/perf-versioning-blame.test.ts",
    "tests/perf-startup-snapshot.test.ts",
    "tests/perf-memory-metadata-budget.test.ts",
    "tests/perf-memory-buffered-storage.test.ts",
    "tests/perf-sidebar-tree.test.ts",
    "tests/perf-table-grid-memory.test.ts",
    "tests/perf-ai-highlight.test.ts",
    "tests/perf-misc-idle-realtime.test.ts",
    "tests/perf-ai-lazy-load.test.ts",
    "tests/perf-value-viewers.test.ts",
    "tests/perf-er-automation.test.ts",
  ],
  browser: [
    "tests/perf-browser.test.ts",
    "tests/perf-grid-lifecycle.test.ts",
    "tests/perf-grid-row-height.test.ts",
    "tests/perf-bundle.test.ts",
    "tests/perf-app.test.ts",
    "tests/perf-query-history.test.ts",
    "tests/perf-query-history-modal.test.ts",
    "tests/perf-query-navigator.test.ts",
    "tests/perf-query-outline.test.ts",
    "tests/perf-query-members.test.ts",
    "tests/perf-view-editor-metadata.test.ts",
    "tests/perf-monitor-logs.test.ts",
    "tests/perf-segmented-control.test.ts",
    "tests/perf-motion-states.test.ts",
    "tests/perf-palette-loading.test.ts",
    "tests/perf-view-switch.test.ts",
    "tests/perf-studio-palette.test.ts",
    "tests/perf-onboarding.test.ts",
    "tests/perf-seasonal-browser.test.ts",
    "tests/perf-mcp-browser.test.ts",
    "tests/perf-compare-picker-browser.test.ts",
    "tests/query-qol-browser.test.ts",
    "tests/perf-ai-stream.test.ts",
    "tests/storage-browser.test.ts",
    "tests/perf-idle-timers.test.ts",
    "tests/perf-table-history-diff.test.ts",
  ],
  throttle: ["tests/perf-throttle.test.ts"],
} as const;

function windowsCpuTime() {
  const { symbols } = dlopen("kernel32.dll", {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    GetProcessTimes: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  return (pid: number) => {
    const handle = symbols.OpenProcess(0x1000, 0, pid);
    if (!handle) throw new Error(`OpenProcess failed for process ${pid}`);
    return () => {
      const [creation, exit, kernel, user] = Array.from({ length: 4 }, () => new BigUint64Array(1));
      const read = symbols.GetProcessTimes(handle, creation, exit, kernel, user);
      symbols.CloseHandle(handle);
      if (!read) throw new Error(`GetProcessTimes failed for process ${pid}`);
      return { user: user[0] / 10n, system: kernel[0] / 10n };
    };
  };
}

function calibrateCpu(): CpuCalibration {
  const measured = Bun.spawnSync(
    [process.execPath, resolve(import.meta.dir, "performance-report.ts")],
    { stderr: "inherit" },
  );
  if (!measured.success) throw new Error("CPU calibration failed");
  return JSON.parse(measured.stdout.toString());
}

export function parsePerformanceArgs(args: string[]) {
  let suite: keyof typeof SUITES = "core";
  let engine: "chromium" | "webkit" = "chromium";
  let profile: "standard" | "constrained" = "standard";
  let skipBuild = false;
  let filter: string | null = null;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--skip-build") skipBuild = true;
    else {
      const value = args[++index];
      if (flag === "--suite" && (value === "core" || value === "browser" || value === "throttle"))
        suite = value;
      else if (flag === "--engine" && (value === "chromium" || value === "webkit")) engine = value;
      else if (flag === "--profile" && (value === "standard" || value === "constrained"))
        profile = value;
      else if (flag === "--filter" && value) filter = value;
      else throw new Error(`Invalid performance option: ${flag} ${value ?? ""}`);
    }
  }
  if (suite === "throttle" && engine === "webkit")
    throw new Error("CPU throttling and the JS heap budget require Chromium");
  if (profile === "constrained" && suite !== "throttle")
    throw new Error("The constrained profile requires --suite throttle");
  return { suite, engine, profile, skipBuild, filter };
}

async function run() {
  if (Bun.version !== "1.3.10") throw new Error("Performance reports require Bun 1.3.10");
  const { suite, engine, profile, skipBuild, filter } = parsePerformanceArgs(process.argv.slice(2));
  const directory = resolve(
    process.env.L8DB_PERF_REPORT_DIR ?? `test-artifacts/performance/${suite}-${profile}-${engine}`,
  );
  await mkdir(directory, { recursive: true });
  if (suite !== "core" && !skipBuild) {
    const build = Bun.spawn([process.execPath, "run", "build"], {
      stdout: "inherit",
      stderr: "inherit",
    });
    const result = await build.exited;
    if (result !== 0) {
      process.exitCode = result;
      return;
    }
  }
  const calibration = suite !== "core" && engine === "chromium" ? calibrateCpu() : null;
  if (calibration) console.log(`CPU calibration: ${JSON.stringify(calibration)}`);
  const files: readonly string[] = SUITES[suite];
  const command = [
    process.execPath,
    "test",
    ...files,
    ...(filter ? ["--test-name-pattern", filter] : []),
  ];
  const limits = {
    peakRssBytes: (suite === "core" ? 512 : 1024) * 1024 * 1024,
    cpuMs: (suite === "core" ? 8 : 600) * 1000,
  };
  const cpuRate = profile === "constrained" ? 4 : 1;
  const heapLimitMb = profile === "constrained" ? 256 : 512;
  const log = resolve(directory, "tests.log");
  await Bun.write(log, "");
  const runId = crypto.randomUUID();
  const started = performance.now();
  const env = {
    ...process.env,
    L8DB_PERF_REPORT_DIR: directory,
    L8DB_PERF_RUN_ID: runId,
    L8DB_PERF_ENGINE: engine,
    L8DB_PERF_BROWSER: suite === "browser" ? "1" : "",
    L8DB_PERF_APP: suite === "browser" ? "1" : "",
    L8DB_PERF_STYLED: "1",
    L8DB_PERF_THROTTLE: suite === "throttle" ? "1" : "",
    L8DB_PERF_CPU_RATE: String(cpuRate),
    L8DB_PERF_CPU_CALIBRATION: calibration ? JSON.stringify(calibration) : "",
    L8DB_PERF_HEAP_LIMIT_MB: String(heapLimitMb),
  };
  const trackCpuTime = process.platform === "win32" ? windowsCpuTime() : null;
  const runFiles = async (selected: readonly string[], pattern = filter) => {
    const child = Bun.spawn(
      [process.execPath, "test", ...selected, ...(pattern ? ["--test-name-pattern", pattern] : [])],
      {
        env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: suite === "core" ? 60_000 : 900_000,
      },
    );
    const readCpuTime = trackCpuTime?.(child.pid);
    let outputTail = "";
    let results = "";
    const capture = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      let pending = "";
      const collect = (lines: string[]) => {
        for (const line of lines) if (/\((pass|fail)\) /.test(line)) results += `${line}\n`;
      };
      for await (const chunk of stream) {
        process.stdout.write(chunk);
        const text = decoder.decode(chunk, { stream: true });
        outputTail = (outputTail + text).slice(-16_384);
        const lines = (pending + text).split(/\r?\n/);
        pending = lines.pop() ?? "";
        collect(lines);
        await appendFile(log, chunk);
      }
      collect([pending]);
    };
    const [exitCode] = await Promise.all([
      child.exited,
      capture(child.stdout),
      capture(child.stderr),
    ]);
    const cpuTime = readCpuTime?.();
    const usage = child.resourceUsage();
    const unmatched = Boolean(filter) && /matched 0 tests/.test(outputTail);
    return {
      exitCode: unmatched && exitCode !== 0 ? 0 : exitCode,
      signal: child.signalCode,
      executedTests: unmatched ? 0 : executedTestCount(outputTail),
      resources: usage
        ? normalizeProcessResources(
            cpuTime ? { maxRSS: usage.maxRSS, cpuTime } : usage,
            process.platform,
          )
        : null,
      outcomes: testOutcomes(results),
    };
  };
  const fileRuns: FileRun[] = [];
  let signal: string | null = null;
  let retries: { failed: string[]; confirmed: string[]; attempts: object[] } | null = null;
  let startup: FileRun["resources"] = null;
  const confirmRun = async (
    selected: readonly string[],
    result: Awaited<ReturnType<typeof runFiles>>,
  ) => {
    const failed = [...result.outcomes]
      .filter(([, outcome]) => outcome === "fail")
      .map(([name]) => name);
    if (result.exitCode === 0 || result.signal !== null || failed.length === 0) return;
    const reruns = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const rerun = await runFiles(selected, testNamePattern(failed));
      reruns.push({ outcomes: rerun.outcomes, executedTests: rerun.executedTests });
    }
    const confirmed = confirmedFailures(failed, reruns);
    retries = {
      failed: [...(retries?.failed ?? []), ...failed],
      confirmed: [...(retries?.confirmed ?? []), ...confirmed],
      attempts: [
        ...(retries?.attempts ?? []),
        ...reruns.map((rerun) => ({
          executedTests: rerun.executedTests,
          failed: [...rerun.outcomes]
            .filter(([, outcome]) => outcome === "fail")
            .map(([name]) => name),
        })),
      ],
    };
    if (confirmed.length === 0) result.exitCode = 0;
  };
  if (suite === "core") {
    const samples = [];
    for (let sample = 0; sample < 5; sample++)
      samples.push(
        (await runFiles(["tests/performance-report.test.ts"], "^l8db startup baseline$")).resources,
      );
    startup = medianResources(samples);
    for (const file of files) {
      const result = await runFiles([file]);
      signal ??= result.signal;
      await confirmRun([file], result);
      fileRuns.push({ file, ...result });
    }
  } else {
    const result = await runFiles(files);
    signal = result.signal;
    await confirmRun(files, result);
    fileRuns.push({ file: files.join(" "), ...result });
  }
  const combined = combineFileRuns(fileRuns);
  const { exitCode, executedTests, resources } = combined;
  const wallMs = performance.now() - started;
  const budgets = fileBudgets(fileRuns, limits, startup);
  const violations = budgets.violations;
  if (executedTests === null) violations.push("Executed test count was not reported");
  else if (executedTests === 0) violations.push("No tests executed");
  for (const file of combined.failedFiles) violations.push(`Test run failed: ${file}`);
  const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim();
  const dirty = Bun.spawnSync(["git", "status", "--porcelain"]).stdout.length > 0;
  const report = {
    version: 1,
    runId,
    capturedAt: new Date().toISOString(),
    revision,
    dirty,
    suite,
    profile,
    filter,
    engine: suite === "core" ? null : engine,
    hardware: {
      platform: process.platform,
      architecture: arch(),
      kernel: release(),
      cpu: cpus()[0]?.model ?? null,
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
    },
    runtime: Bun.version,
    command,
    cpuRate: suite === "throttle" ? cpuRate : null,
    appliedCpuRate: suite === "throttle" ? calibratedCpuRate(cpuRate, calibration) : null,
    cpuCalibration: calibration,
    heapLimitMb: suite === "throttle" ? heapLimitMb : null,
    wallMs,
    resources,
    startupResources: startup,
    budgetedResources: budgets.budgetedResources,
    mostExpensiveFile: budgets.mostExpensiveFile,
    resourceScope:
      suite === "core"
        ? "OS resource usage per test file subprocess: each file's peak RSS and CPU time minus the start-up cost must stay within the limits; resources and budgetedResources sum CPU time over all files as information"
        : "OS resource usage for the test subprocess; not a summed application process tree",
    limits,
    exitCode,
    executedTests,
    signal,
    files: budgets.files,
    retries,
    violations,
  };
  await Bun.write(resolve(directory, "resources.json"), JSON.stringify(report, null, 2));
  console.log(`Performance report: ${directory}`);
  for (const violation of violations) console.error(violation);
  process.exitCode = exitCode === 0 && violations.length === 0 ? 0 : 1;
}

if (import.meta.main) await run();
