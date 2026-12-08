import { invoke } from "@tauri-apps/api/core";

export function takeMcpOpenRequests<T>(): Promise<T[]> {
  return invoke<T[]>("mcp_take_open_requests");
}
