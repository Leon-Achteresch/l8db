import { error as logError } from "@tauri-apps/plugin-log";
import { redactErrorMessage } from "./redact";
import type { DiagnosticsError } from "./types";

const errorLog: DiagnosticsError[] = [];

const ERROR_LIMIT = 20;

const listeners = new Set<(error: DiagnosticsError) => void>();

export function onDiagnosticError(listener: (error: DiagnosticsError) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function recordDiagnosticError(source: string, message: string): void {
  const redacted = redactErrorMessage(message);
  const entry = { at: new Date().toISOString(), source, message: redacted };
  errorLog.unshift(entry);
  for (const listener of listeners) listener(entry);
  logError(`[${source}] ${redacted}`).catch(() => undefined);
  if (errorLog.length > ERROR_LIMIT) errorLog.length = ERROR_LIMIT;
}

export function recentDiagnosticErrors(): DiagnosticsError[] {
  return [...errorLog];
}

export function clearDiagnosticErrors(): void {
  errorLog.length = 0;
}

export function installDiagnosticsErrorCapture(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("error", (event) => {
    recordDiagnosticError("window.error", event.message ?? String(event.error ?? ""));
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    recordDiagnosticError(
      "unhandledrejection",
      reason instanceof Error ? reason.message : String(reason),
    );
  });
}
