import { invoke } from "@tauri-apps/api/core";
import type { FileEntry, FileRange, ListDirectoryOptions } from "@/lib/extensions/contracts";

export async function listExtensionDirectory(
  path: string,
  options: ListDirectoryOptions,
  folders: string[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => {
    void invoke("extension_cancel_list_directory", { requestId }).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await invoke<FileEntry[]>("extension_list_directory", {
      path,
      folders,
      requestId,
      pattern: options.pattern,
      recursive: options.recursive,
      limit: options.limit,
    });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export function statExtensionFile(path: string, folders: string[]) {
  return invoke<FileEntry>("extension_stat_file", { path, folders });
}

export function readExtensionFileRange(
  path: string,
  offset: number,
  length: number,
  folders: string[],
) {
  return invoke<FileRange>("extension_read_file_range", { path, offset, length, folders });
}

export function readExtensionTextFile(path: string, folders: string[]) {
  return invoke<string>("extension_read_text_file", { path, folders });
}
