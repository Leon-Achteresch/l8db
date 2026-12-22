import { type ReactNode, useId } from "react";

interface Props {
  title: string;
  feature?: string;
  children: ReactNode;
}

export function SettingsGroup({ title, feature, children }: Props) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-feature={feature}>
      <h3 id={id} className="px-4 pb-2 text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      <div className="rounded-2xl bg-muted/30 px-4 py-1.5">{children}</div>
    </section>
  );
}
