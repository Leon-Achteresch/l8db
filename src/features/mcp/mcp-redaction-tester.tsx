import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type McpConfig, redactPreview } from "@/lib/mcp";
import { cn } from "@/lib/utils";

interface McpRedactionTesterProps {
  config: McpConfig;
}

export function McpRedactionTester({ config }: McpRedactionTesterProps) {
  const [column, setColumn] = useState("kunden_notiz");
  const [text, setText] = useState(
    "Kontakt: max.mustermann@example.com, IBAN DE89 3704 0044 0532 0130 00, Tel +49 170 1234567, Passwort: geheim1234!",
  );
  const [result, setResult] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      redactPreview(config, column, text)
        .then(setResult)
        .catch((error) => setResult(String(error)));
    }, 200);
    return () => clearTimeout(timer);
  }, [config, column, text]);

  const masked = Boolean(result) && result !== text;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">Testen</h3>
        <span
          className={cn(
            "flex items-center gap-1.5 text-[11px]",
            masked ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              masked ? "bg-emerald-500" : "bg-muted-foreground/40",
            )}
          />
          {masked ? "Maskiert" : "Unverändert"}
        </span>
      </div>
      <div className="grid items-stretch gap-3 lg:grid-cols-[1fr_auto_1fr]">
        <div className="flex flex-col gap-2">
          <Input
            aria-label="Spaltenname"
            className="h-8 font-mono text-xs"
            value={column}
            onChange={(event) => setColumn(event.target.value)}
            placeholder="Spaltenname"
          />
          <Textarea
            aria-label="Testtext"
            rows={4}
            className="flex-1 resize-none font-mono text-xs"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Text mit sensiblen Daten"
          />
        </div>
        <ArrowRight
          aria-hidden
          className="hidden size-4 self-center text-muted-foreground lg:block"
        />
        <output
          aria-live="polite"
          className="min-h-28 rounded-xl bg-muted/40 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90 select-all"
        >
          {result || "…"}
        </output>
      </div>
    </div>
  );
}
