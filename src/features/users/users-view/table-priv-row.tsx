import { memo, type Ref } from "react";
import { Badge } from "@/components/ui/badge";
import { TABLE_PRIVS } from "@/features/users/users-view/constants";
import { PrivCheckbox } from "@/features/users/users-view/priv-checkbox";
import { allPrivsGranted, applicablePrivs, privKey } from "@/features/users/users-view/priv-key";
import type { PrivilegeChange, TablePrivileges } from "@/lib/db";
import { cn } from "@/lib/utils";

export const TablePrivRow = memo(function TablePrivRow({
  rowRef,
  index,
  tp,
  roleName,
  pendingPrivs,
  onToggle,
}: {
  rowRef?: Ref<HTMLTableRowElement>;
  index?: number;
  tp: TablePrivileges;
  roleName: string;
  pendingPrivs: string;
  onToggle: (change: PrivilegeChange) => void;
}) {
  const allGranted = allPrivsGranted(tp);
  const applicable = applicablePrivs(tp.object_type);
  const pending = pendingPrivs === "" ? [] : pendingPrivs.split(",");

  const handleToggleAll = () => {
    onToggle({
      grant: !allGranted,
      privilege: "ALL PRIVILEGES",
      object_type: tp.object_type,
      schema: tp.schema,
      table: tp.table,
      role_name: roleName,
    });
  };

  return (
    <tr ref={rowRef} data-index={index} className="border-t hover:bg-muted/20 transition-colors">
      <td
        className="px-3 py-1 font-mono text-xs truncate max-w-[220px]"
        title={tp.column_privileges ?? undefined}
      >
        {tp.table}
        {tp.column_privileges && (
          <span className="ml-2 text-muted-foreground">{tp.column_privileges}</span>
        )}
      </td>
      <td className="px-2 py-1">
        <Badge
          variant="outline"
          className={cn(
            "text-[10px] px-1.5 py-0",
            tp.object_type === "view" && "border-cyan-500/30 text-cyan-600 dark:text-cyan-400",
            tp.object_type === "sequence" &&
              "border-amber-500/30 text-amber-600 dark:text-amber-400",
          )}
        >
          {tp.object_type === "materialized_view" ? "mview" : tp.object_type}
        </Badge>
      </td>
      {TABLE_PRIVS.map((priv) => {
        if (!applicable.includes(priv))
          return (
            <td key={priv} className="px-1 py-1 text-center text-xs text-muted-foreground">
              –
            </td>
          );
        const hasPriv = privKey(tp, priv);
        const isPending = pending.includes(priv);
        return (
          <td key={priv} className="px-1 py-1 text-center">
            <PrivCheckbox
              checked={hasPriv}
              pending={isPending}
              onToggle={() =>
                onToggle({
                  grant: !hasPriv,
                  privilege: priv,
                  object_type: tp.object_type,
                  schema: tp.schema,
                  table: tp.table,
                  role_name: roleName,
                })
              }
            />
          </td>
        );
      })}
      <td className="px-1 py-1 text-center">
        <PrivCheckbox checked={allGranted} pending={false} onToggle={handleToggleAll} />
      </td>
    </tr>
  );
});
