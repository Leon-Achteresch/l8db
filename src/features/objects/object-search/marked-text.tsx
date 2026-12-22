import { useMemo } from "react";
import { markText } from "@/lib/source-search";

export function MarkedText({ text, pattern }: { text: string; pattern: RegExp }) {
  const parts = useMemo(() => markText(text, pattern), [text, pattern]);
  return parts.map((part, index) =>
    part.hit ? (
      <mark key={index} className="rounded-[2px] bg-primary/25 text-foreground">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}
