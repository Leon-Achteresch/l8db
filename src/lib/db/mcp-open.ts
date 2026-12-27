import { invoke } from "@tauri-apps/api/core";

export function takeMcpOpenRequests<T>(): Promise<T[]> {
  return invoke<T[]>("mcp_take_open_requests");
}

export function answerAppCheck(id: string, report: object): Promise<void> {
  return invoke("mcp_answer_app_check", { id, report });
}
