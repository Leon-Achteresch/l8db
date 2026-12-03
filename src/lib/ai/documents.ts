import { type AiDocument, aiDocumentSave } from "@/lib/db/ai";

export const AI_DOCUMENT_LIMIT = 5;
export const AI_DOCUMENT_MAX_BYTES = 25_000_000;
export const AI_DOCUMENT_EXTENSIONS = [
  "pdf",
  "docx",
  "pptx",
  "odt",
  "odp",
  "txt",
  "md",
  "markdown",
  "sql",
  "log",
  "xml",
  "html",
  "htm",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "pks",
  "pkb",
  "pck",
  "pls",
  "prc",
  "fnc",
  "trg",
  "tps",
  "tpb",
  "sh",
  "ps1",
  "bat",
  "py",
  "js",
  "ts",
  "java",
  "cs",
  "go",
  "rs",
];

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? "";

export function aiDocumentPath(path: string): boolean {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot >= 0 && AI_DOCUMENT_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

export function clipboardDocuments(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((file) => aiDocumentPath(file.name));
}

export async function aiDocument(bytes: Uint8Array, name: string): Promise<AiDocument> {
  if (bytes.length > AI_DOCUMENT_MAX_BYTES) throw new Error("Dokument ist zu groß (max. 25 MB)");
  const saved = await aiDocumentSave(bytes, name);
  return { ...saved, name };
}

export async function aiDocumentFromPath(path: string): Promise<AiDocument> {
  const { readFile, stat } = await import("@tauri-apps/plugin-fs");
  if ((await stat(path)).size > AI_DOCUMENT_MAX_BYTES)
    throw new Error("Dokument ist zu groß (max. 25 MB)");
  return aiDocument(await readFile(path), fileName(path));
}

export async function aiDocumentFromFile(file: File): Promise<AiDocument> {
  if (file.size > AI_DOCUMENT_MAX_BYTES) throw new Error("Dokument ist zu groß (max. 25 MB)");
  return aiDocument(new Uint8Array(await file.arrayBuffer()), file.name);
}

export function addAiDocuments(current: AiDocument[], added: AiDocument[]): AiDocument[] {
  const result = current.slice(0, AI_DOCUMENT_LIMIT);
  for (const document of added) {
    if (result.length >= AI_DOCUMENT_LIMIT) break;
    if (!result.some((entry) => entry.id === document.id)) result.push(document);
  }
  return result;
}
