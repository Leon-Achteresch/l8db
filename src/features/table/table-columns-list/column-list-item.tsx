import { CheckCheckIcon, CopyIcon, PencilIcon, SaveIcon, XIcon } from "lucide-react";
import { motion } from "motion/react";
import { memo, type Ref } from "react";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { DataTypeCombobox } from "@/features/alter-table/alter-table-view/data-type-combobox";
import { copyText } from "@/lib/clipboard";
import { columnTypeLabel } from "@/lib/column-type";
import type { AlterColumnRequest, DatabaseKind, DetailedColumnInfo } from "@/lib/db";
import { mysqlColumnOnUpdate } from "@/lib/mysql-column-update";
import { oracleColumnTextLimit } from "@/lib/oracle-column-text-limit";
import { capabilitiesFor, DEFAULT_TERMS } from "@/lib/providers";
import { getTypeConfig } from "./column-type-config";
import { type ColumnUpdateFeature, ColumnUpdateRule } from "./column-update-rule";

export const ColumnListItem = memo(function ColumnListItem({
  column,
  updateFeature,
  textLimitFeature,
  copied,
  setCopiedColumn,
  editable,
  editing,
  editForm,
  setEditForm,
  kind,
  saving,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
}: {
  column: DetailedColumnInfo;
  updateFeature?: ColumnUpdateFeature;
  textLimitFeature?: { ref: Ref<HTMLSpanElement>; isNew: boolean };
  copied: boolean;
  setCopiedColumn: (name: string | null) => void;
  editable: boolean;
  editing: boolean;
  editForm: AlterColumnRequest | null;
  setEditForm: (
    form: AlterColumnRequest | ((form: AlterColumnRequest) => AlterColumnRequest),
  ) => void;
  kind?: DatabaseKind;
  saving: boolean;
  onStartEdit: (column: DetailedColumnInfo) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
}) {
  const dataType = columnTypeLabel(column.data_type, column.character_maximum_length);
  const columnDefault = /^"[^"]+"\."ISEQ\$\$_\d+"\.nextval$/i.test(column.column_default ?? "")
    ? "Identity"
    : column.column_default;
  const IconComponent = getTypeConfig(column.data_type, column.is_primary_key).icon;
  const caps = capabilitiesFor(kind);
  const updateRule = mysqlColumnOnUpdate(column, kind);
  const textLimit = oracleColumnTextLimit(column, kind);
  const primaryKey = caps.terms.primary_key;

  return (
    <motion.div
      layout
      layoutDependency={editing}
      variants={{ hidden: { opacity: 0, y: 6 }, visible: { opacity: 1, y: 0 } }}
      className={`group grid min-h-9 min-w-[720px] grid-cols-[minmax(190px,1.5fr)_minmax(145px,1fr)_90px_minmax(180px,1.3fr)_4rem] items-center gap-3 rounded-lg px-3 py-1 transition-colors ${
        editing ? "bg-primary/10 py-1.5" : "hover:bg-muted/40"
      }`}
    >
      {editing && kind && editForm ? (
        <>
          <div className="flex items-center gap-2">
            <span className="w-5 text-right text-xs font-semibold text-muted-foreground tabular-nums">
              {column.ordinal_position}
            </span>
            <Input
              aria-label={`Name von ${column.name}`}
              value={editForm.new_name ?? column.name}
              onChange={(event) =>
                setEditForm((form) => ({ ...form, new_name: event.target.value }))
              }
              className="h-8 min-w-0 font-mono text-xs"
              autoFocus
            />
          </div>
          <DataTypeCombobox
            value={editForm.data_type ?? column.data_type}
            onChange={(data_type) => setEditForm((form) => ({ ...form, data_type }))}
            kind={kind}
            className="h-8"
          />
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              checked={editForm.set_not_null ?? false}
              onCheckedChange={(set_not_null) => setEditForm((form) => ({ ...form, set_not_null }))}
              aria-label={`${column.name} als Pflichtfeld markieren`}
            />
            <span className="text-xs text-muted-foreground">Pflicht</span>
          </div>
          <Input
            aria-label={`Standardwert von ${column.name}`}
            value={editForm.new_default ?? ""}
            onChange={(event) =>
              setEditForm((form) => ({ ...form, new_default: event.target.value }))
            }
            placeholder="Kein Standardwert"
            className="h-8 font-mono text-xs"
          />
          <div className="flex items-center justify-end gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              onClick={onCancelEdit}
              disabled={saving}
            >
              <XIcon className="size-4" />
              <span className="sr-only">Abbrechen</span>
            </Button>
            <Button size="icon" className="size-8" onClick={onSaveEdit} disabled={saving}>
              <SaveIcon className="size-4" />
              <span className="sr-only">Speichern</span>
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="w-5 shrink-0 text-right text-xs font-semibold text-muted-foreground tabular-nums">
              {column.ordinal_position}
            </span>
            <IconComponent
              className={`size-3.5 shrink-0 ${
                column.is_primary_key ? "text-amber-500" : "text-muted-foreground"
              }`}
            />
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[13px] font-medium">
                <span className="truncate">{column.name}</span>
                {column.is_primary_key && (
                  <span
                    className="shrink-0 rounded-full bg-amber-500/10 px-1.5 text-[10px] font-medium text-amber-500"
                    title={primaryKey}
                  >
                    {primaryKey === DEFAULT_TERMS.primary_key ? "PK" : primaryKey}
                  </span>
                )}
              </p>
              {column.comment && (
                <p className="truncate text-xs text-muted-foreground" title={column.comment}>
                  {column.comment}
                </p>
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-mono text-xs text-muted-foreground" title={dataType}>
              {dataType}
            </span>
            {updateRule ? (
              <ColumnUpdateRule expression={updateRule} feature={updateFeature} />
            ) : null}
            {textLimit && (
              <span
                ref={textLimitFeature?.ref}
                className="flex items-center gap-1 text-[11px] leading-tight text-muted-foreground"
                title={`Deklarierte Textgrenze: ${textLimit.length} ${textLimit.unit === "BYTE" ? "Byte" : "Zeichen"}`}
                data-oracle-text-limit
              >
                {textLimit.length} {textLimit.unit}
                {textLimitFeature?.isNew && <NewBadge />}
              </span>
            )}
          </div>
          {caps.constraints ? (
            <>
              <span
                className={`text-xs ${column.is_nullable ? "text-muted-foreground" : "text-foreground/90"}`}
              >
                {column.is_nullable ? "Erlaubt" : "Pflicht"}
              </span>
              <span
                className="truncate font-mono text-xs text-muted-foreground"
                title={column.column_default ?? "Kein Standardwert"}
              >
                {columnDefault ?? "—"}
              </span>
            </>
          ) : (
            <>
              <span />
              <span />
            </>
          )}
          <div className="flex items-center justify-end opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            {editable && (
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                onClick={() => onStartEdit(column)}
              >
                <PencilIcon className="size-3.5" />
                <span className="sr-only">{column.name} bearbeiten</span>
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              onClick={() => {
                copyText(column.name);
                setCopiedColumn(column.name);
                setTimeout(() => setCopiedColumn(null), 1500);
              }}
            >
              {copied ? (
                <CheckCheckIcon className="size-3.5 text-emerald-500" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              <span className="sr-only">{column.name} kopieren</span>
            </Button>
          </div>
        </>
      )}
    </motion.div>
  );
});
