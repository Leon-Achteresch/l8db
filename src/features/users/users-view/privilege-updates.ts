import { applicablePrivs } from "@/features/users/users-view/priv-key";
import type { PrivilegeChange, RolePrivileges, TablePrivileges } from "@/lib/db";

type PrivilegeField =
  | "select"
  | "insert"
  | "update"
  | "delete"
  | "truncate"
  | "references"
  | "trigger";

const PRIVILEGE_FIELDS: Record<string, PrivilegeField> = {
  SELECT: "select",
  INSERT: "insert",
  UPDATE: "update",
  DELETE: "delete",
  TRUNCATE: "truncate",
  REFERENCES: "references",
  TRIGGER: "trigger",
};

const isTarget = (tp: TablePrivileges, change: PrivilegeChange) =>
  tp.schema === change.schema && tp.table === change.table && tp.object_type === change.object_type;

function grantOnTable(tp: TablePrivileges, change: PrivilegeChange): TablePrivileges {
  const privileges =
    change.privilege === "ALL PRIVILEGES" ? applicablePrivs(tp.object_type) : [change.privilege];
  const next = { ...tp };
  for (const privilege of privileges) {
    const field = PRIVILEGE_FIELDS[privilege];
    if (field) next[field] = change.grant;
  }
  return next;
}

export function applyPrivilegeChange(
  data: RolePrivileges,
  change: PrivilegeChange,
): RolePrivileges {
  if (change.object_type === "schema") {
    return {
      ...data,
      schemas: data.schemas.map((sp) =>
        sp.schema !== change.schema
          ? sp
          : change.privilege === "USAGE"
            ? { ...sp, usage: change.grant }
            : { ...sp, create: change.grant },
      ),
    };
  }
  return {
    ...data,
    tables: data.tables.map((tp) => (isTarget(tp, change) ? grantOnTable(tp, change) : tp)),
  };
}

export function restorePrivilegeEntry(
  data: RolePrivileges,
  previous: RolePrivileges,
  change: PrivilegeChange,
): RolePrivileges {
  if (change.object_type === "schema") {
    const before = previous.schemas.find((sp) => sp.schema === change.schema);
    if (!before) return data;
    return {
      ...data,
      schemas: data.schemas.map((sp) => (sp.schema === change.schema ? before : sp)),
    };
  }
  const before = previous.tables.find((tp) => isTarget(tp, change));
  if (!before) return data;
  return { ...data, tables: data.tables.map((tp) => (isTarget(tp, change) ? before : tp)) };
}

export function createDebouncedTask(task: () => void, delay: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    schedule() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        task();
      }, delay);
    },
    flush() {
      if (!timer) return;
      cancel();
      task();
    },
    cancel,
  };
}
