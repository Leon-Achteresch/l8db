import { type ReactNode, useRef, useState } from "react";
import { useInView } from "@/lib/hooks/use-in-view";

export function ConnectionCardSlot({
  eager,
  name,
  scrollRoot,
  children,
}: {
  eager: boolean;
  name: string;
  scrollRoot: Element | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useInView(ref, scrollRoot, "100% 0px");
  const [seen, setSeen] = useState(eager);
  if ((eager || near) && !seen) setSeen(true);
  if (seen) return children;
  return <div ref={ref} data-card={name} aria-hidden className="min-h-40 rounded-xl bg-muted/40" />;
}
