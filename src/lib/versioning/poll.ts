import { versioningRepository } from "@/lib/db";
import type { RepositoryStatus } from "./types";

export const VERSIONING_POLL_OPEN_MS = 15_000;
export const VERSIONING_POLL_CLOSED_MS = 60_000;

export const statusFingerprint = (status: RepositoryStatus) =>
  [
    status.repo,
    status.head ?? "",
    status.branch ?? "",
    status.branches.join("\n"),
    status.changes,
    status.history,
    status.files.length,
    status.files.join("\n"),
  ].join("\0");

export async function pollRepositoryStatus(
  repo: string,
  previous: string | null,
  reload: (status: RepositoryStatus) => Promise<void>,
): Promise<boolean> {
  const status = await versioningRepository<RepositoryStatus>({ action: "status", repo });
  if (statusFingerprint(status) === previous) return false;
  await reload(status);
  return true;
}
