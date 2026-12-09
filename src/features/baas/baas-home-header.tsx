import type { ReactNode, Ref } from "react";
import { AnimatedBadge, type AnimatedBadgeStatus } from "@/components/motion/animated-badge";
import { NewBadge } from "@/components/new-badge";
import { Skeleton } from "@/components/ui/skeleton";

const formatter = new Intl.NumberFormat("de-DE");

export interface BaasHomeCount {
  label: string;
  value: number | null | undefined;
  more?: boolean;
  onClick?: () => void;
}

export function BaasHomeHeader({
  provider,
  host,
  status,
  title,
  titleRef,
  isNew,
  counts,
  pending,
  actions,
}: {
  provider: string;
  host: ReactNode;
  status?: { tone: AnimatedBadgeStatus; label: string };
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  isNew?: boolean;
  counts: BaasHomeCount[];
  pending?: boolean;
  actions: ReactNode;
}) {
  return (
    <header className="mb-6 grid gap-x-6 gap-y-4 md:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0">
        <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span className="eyebrow">{provider}</span>
          <span>/</span>
          <span className="max-w-72 truncate font-mono">{host}</span>
          {status && (
            <AnimatedBadge size="sm" className="ml-1" status={status.tone}>
              {status.label}
            </AnimatedBadge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 ref={titleRef} className="truncate text-3xl font-semibold tracking-[-0.045em]">
            {title}
          </h1>
          {isNew && <NewBadge />}
        </div>
        <div className="mt-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-[13px] text-muted-foreground">
          {counts.map((count) => {
            const body = (
              <>
                {pending ? (
                  <Skeleton className="inline-block h-3 w-5 translate-y-0.5" />
                ) : (
                  <span className="font-medium tabular-nums text-foreground">
                    {count.value == null
                      ? "–"
                      : `${formatter.format(count.value)}${count.more ? "+" : ""}`}
                  </span>
                )}
                {count.label}
              </>
            );
            return count.onClick ? (
              <button
                key={count.label}
                type="button"
                onClick={count.onClick}
                className="flex items-baseline gap-1 rounded-sm transition-colors hover:text-foreground"
              >
                {body}
              </button>
            ) : (
              <span key={count.label} className="flex items-baseline gap-1">
                {body}
              </span>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </header>
  );
}
