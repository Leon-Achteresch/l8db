import { KeyRoundIcon, LinkIcon } from "lucide-react";

export function DataTableKeyIcon({ primaryKey, isFk }: { primaryKey: boolean; isFk: boolean }) {
  if (primaryKey)
    return (
      <KeyRoundIcon
        aria-label="Primärschlüssel"
        className="size-3 shrink-0 text-amber-600 dark:text-amber-400"
      />
    );
  if (isFk)
    return <LinkIcon aria-label="Fremdschlüssel" className="size-3 shrink-0 text-blue-500" />;
  return null;
}
