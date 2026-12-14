import { invoke } from "@tauri-apps/api/core";

export interface ProcessStats {
  memoryBytes: number;
  hostMemoryBytes: number;
  footprintBytes: number | null;
  hostFootprintBytes: number | null;
  cpuPercent: number | null;
  hostCpuPercent: number | null;
  processes: number;
  windows: number;
  totalMemoryBytes: number;
  cores: number;
}

export function processStats(): Promise<ProcessStats> {
  return invoke<ProcessStats>("process_stats");
}
