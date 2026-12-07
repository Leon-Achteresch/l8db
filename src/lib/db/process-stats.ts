import { invoke } from "@tauri-apps/api/core";

export interface ProcessStats {
  memoryBytes: number;
  footprintBytes: number | null;
  cpuPercent: number | null;
  processes: number;
  totalMemoryBytes: number;
  cores: number;
}

export function processStats(): Promise<ProcessStats> {
  return invoke<ProcessStats>("process_stats");
}
