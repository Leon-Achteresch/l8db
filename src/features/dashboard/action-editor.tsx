import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  type DashboardAction,
  type DashboardVariable,
  paramsFromSql,
  templateProblem,
  type VariableType,
} from "@/lib/dashboards";
import { useSqlDialect } from "./use-sql-dialect";

const TYPES: [VariableType, string][] = [
  ["text", "Text"],
  ["number", "Zahl"],
  ["date", "Datum"],
  ["select", "Auswahl"],
];

export function ActionEditor({
  action,
  variables,
  onSave,
  onCancel,
}: {
  action: DashboardAction;
  variables: DashboardVariable[];
  onSave: (action: DashboardAction) => void;
  onCancel: () => void;
}) {
  const kind = useSqlDialect();
  const id = useId();
  const [draft, setDraft] = useState(action);
  const [optionText, setOptionText] = useState<Record<string, string>>({});
  const params = paramsFromSql(draft.sql, variables, draft.params);
  const next = { ...draft, name: draft.name.trim(), params };
  const problem = draft.sql.trim() ? templateProblem(next, variables, kind) : null;
  const setParam = (name: string, patch: Partial<(typeof params)[number]>) =>
    setDraft((current) => ({
      ...current,
      params: paramsFromSql(current.sql, variables, current.params).map((param) =>
        param.name === name ? { ...param, ...patch } : param,
      ),
    }));
  return (
    <form
      className="grid gap-3 rounded-lg bg-muted/40 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (next.name && next.sql.trim() && !problem) onSave(next);
      }}
    >
      <Input
        aria-label="Name der Aktion"
        placeholder="Name, z. B. Erledigt"
        value={draft.name}
        maxLength={60}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        className="h-8 text-sm"
      />
      <Textarea
        aria-label="SQL der Aktion"
        placeholder="UPDATE tickets SET status = 'erledigt' WHERE id = {{id}}"
        value={draft.sql}
        onChange={(event) => setDraft({ ...draft, sql: event.target.value })}
        className="min-h-24 font-mono text-xs"
        spellCheck={false}
      />
      {problem && <p className="text-xs text-destructive">{problem}</p>}
      {params.length > 0 && (
        <div className="grid gap-2">
          {params.map((param) => (
            <div key={param.name} className="grid grid-cols-[1fr_7rem] items-center gap-2">
              <Input
                aria-label={`Beschriftung für ${param.name}`}
                placeholder={param.name}
                value={param.label ?? ""}
                onChange={(event) =>
                  setParam(param.name, { label: event.target.value || undefined })
                }
                className="h-7 text-xs"
              />
              <Select
                value={param.type ?? "text"}
                onValueChange={(type) => setParam(param.name, { type: type as VariableType })}
              >
                <SelectTrigger
                  size="sm"
                  className="h-7 text-xs"
                  aria-label={`Typ von ${param.name}`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TYPES.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {param.type === "select" && (
                <Input
                  aria-label={`Werte für ${param.name}`}
                  placeholder="Werte, durch Komma getrennt"
                  value={optionText[param.name] ?? (param.options ?? []).join(", ")}
                  onChange={(event) => {
                    const text = event.target.value;
                    setOptionText((current) => ({ ...current, [param.name]: text }));
                    setParam(param.name, {
                      options: text
                        .split(",")
                        .map((option) => option.trim())
                        .filter(Boolean),
                    });
                  }}
                  className="col-span-2 h-7 text-xs"
                />
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-xs">
          <Switch
            id={id}
            checked={Boolean(draft.danger)}
            onCheckedChange={(danger) => setDraft({ ...draft, danger: danger || undefined })}
          />
          Rot markieren
        </label>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Abbrechen
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={!next.name || !next.sql.trim() || Boolean(problem)}
          >
            Speichern
          </Button>
        </div>
      </div>
    </form>
  );
}
