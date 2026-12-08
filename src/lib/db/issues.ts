import { invoke } from "@tauri-apps/api/core";

export const issueReportsAvailable = () => invoke<boolean>("issue_reports_available");

export const reportDetectedIssue = (title: string, body: string, signal: string) =>
  invoke<string>("issue_report_detected", { title, body, signal });

export const reportManualIssue = (title: string, body: string, context: string) =>
  invoke<string>("issue_report_manual", { title, body, context });
