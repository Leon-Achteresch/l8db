import { Button } from "@/components/ui/button";

interface SearchEmptyProps {
  term: string;
  schema: string | undefined;
  user: string | undefined;
  unreadable?: number;
  limited?: boolean;
  onAllSchemas: () => void;
}

export function SearchEmpty({
  term,
  schema,
  user,
  unreadable,
  limited,
  onAllSchemas,
}: SearchEmptyProps) {
  const scope = schema ? `Schema ${schema}` : "alles";
  return (
    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-1 py-10">
      <p className="text-sm font-medium">„{term}“ nicht gefunden</p>
      <p className="text-xs text-muted-foreground">
        {limited
          ? "Nur ein Teil wurde durchsucht. Suchtext genauer eingeben."
          : `Durchsucht: ${scope}${user ? `, was ${user} lesen darf` : ""}`}
      </p>
      {unreadable ? (
        <p className="text-xs text-muted-foreground">
          {unreadable} verschlüsselt, nicht durchsuchbar
        </p>
      ) : null}
      {schema ? (
        <Button variant="secondary" size="sm" className="mt-3" onClick={onAllSchemas}>
          Alle Schemas durchsuchen
        </Button>
      ) : null}
    </div>
  );
}
