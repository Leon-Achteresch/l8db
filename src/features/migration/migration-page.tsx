import type { ReactNode } from "react";

interface Props {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function MigrationPage({ title, children, footer }: Props) {
  return (
    <div className="@container">
      <h2 aria-live="polite" className="text-2xl font-semibold tracking-tight">
        {title}
      </h2>
      <div className="mt-6">{children}</div>
      {footer && <div className="mt-8 flex items-center justify-between gap-3">{footer}</div>}
    </div>
  );
}
