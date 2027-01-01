import { Fragment, useContext } from "react";
import { NewBadge } from "@/components/new-badge";
import { ContextMenuLabel, ContextMenuSeparator } from "@/components/ui/context-menu";
import { ContextMenuCollectContext } from "@/components/ui/context-menu/context-menu-lazy";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { objectTimesRows } from "@/lib/object-times";
import { useObjectTimesQuery } from "@/lib/queries/routine-queries";

interface ObjectTimesMenuFooterProps {
  schema: string;
  name: string;
  types: readonly string[];
}

export function ObjectTimesMenuFooter({ schema, name, types }: ObjectTimesMenuFooterProps) {
  const { data } = useObjectTimesQuery(schema, name);
  const feature = useNewFeatureVisibility<HTMLElement>("sidebar.object-menu.times");
  const collecting = useContext(ContextMenuCollectContext);
  const rows = data ? objectTimesRows(data, types) : [];
  if (!rows.length) return null;
  if (collecting)
    return (
      <>
        <ContextMenuSeparator />
        <div ref={feature.ref}>
          {feature.isNew ? <NewBadge /> : null}
          {rows.map((row) => (
            <Fragment key={row.label ?? "object"}>
              {row.label ? (
                <ContextMenuLabel>
                  {row.label}
                  {row.invalid ? " · invalid" : ""}
                </ContextMenuLabel>
              ) : null}
              <ContextMenuLabel>Erstellt: {row.created}</ContextMenuLabel>
              <ContextMenuLabel>Letzte DDL: {row.lastDdl}</ContextMenuLabel>
            </Fragment>
          ))}
        </div>
      </>
    );
  return (
    <>
      <ContextMenuSeparator />
      <dl
        ref={feature.ref}
        data-slot="object-times"
        className="grid grid-cols-[auto_auto] gap-x-3 px-2.5 py-1.5 text-[11px] leading-4 text-muted-foreground tabular-nums"
      >
        {feature.isNew ? <NewBadge className="col-span-2 mb-1 justify-self-start" /> : null}
        {rows.map((row) => (
          <div key={row.label ?? "object"} className="contents">
            {row.label ? (
              <dt
                className={`col-span-2 font-medium text-foreground/70 ${rows[0] === row ? "" : "pt-1"}`}
              >
                {row.label}
                {row.invalid ? <span className="ml-1.5 text-destructive">invalid</span> : null}
              </dt>
            ) : null}
            <dt>Erstellt</dt>
            <dd className="text-right">{row.created}</dd>
            <dt>Letzte DDL</dt>
            <dd className="text-right">{row.lastDdl}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
