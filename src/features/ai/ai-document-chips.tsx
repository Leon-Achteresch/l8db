import { FileText, LoaderCircle, X } from "lucide-react";
import type { AiDocument } from "@/lib/db/ai";

const size = (document: AiDocument) =>
  document.pages
    ? `${document.pages.toLocaleString("de-DE")} ${document.format === "pptx" || document.format === "odp" ? "Folien" : "Seiten"}`
    : `${document.chars.toLocaleString("de-DE")} Zeichen`;

export function AiDocumentChips({
  documents,
  reading = 0,
  onRemove,
}: {
  documents: AiDocument[];
  reading?: number;
  onRemove?: (id: string) => void;
}) {
  if (!documents.length && !reading) return null;
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Angehängte Dokumente">
      {documents.map((document) => (
        <li
          key={document.id}
          title={document.truncated ? `${document.name}\nGekürzt` : document.name}
          className="flex max-w-full items-center gap-2 rounded-xl bg-muted/70 py-1 pr-1 pl-1 text-[11px]"
        >
          <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-sky-500/15 text-sky-700 dark:text-sky-400">
            <FileText className="size-3.5" />
          </span>
          <span className="min-w-0 truncate font-medium">{document.name}</span>
          <span className="shrink-0 text-muted-foreground">
            {document.truncated ? `${size(document)}, gekürzt` : size(document)}
          </span>
          {onRemove && (
            <button
              type="button"
              aria-label={`${document.name} entfernen`}
              onClick={() => onRemove(document.id)}
              className="grid size-5 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-95"
            >
              <X className="size-3" />
            </button>
          )}
        </li>
      ))}
      {reading > 0 && (
        <li
          aria-label="Dokument wird gelesen"
          className="flex items-center gap-2 rounded-xl bg-muted/70 py-1 pr-2.5 pl-1 text-[11px] text-muted-foreground"
        >
          <span className="grid size-6 place-items-center">
            <LoaderCircle className="size-3.5 animate-spin" />
          </span>
          Wird gelesen
        </li>
      )}
    </ul>
  );
}
