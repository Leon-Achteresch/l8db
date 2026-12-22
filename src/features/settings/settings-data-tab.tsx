import { Link } from "@tanstack/react-router";
import { ArrowRightLeftIcon } from "lucide-react";
import { useState } from "react";
import { SegmentedControl } from "@/components/motion/segmented-control";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { MultiTargetSettingsRow } from "@/features/settings/multi-target-settings-row";
import { SettingsFilterOperators } from "@/features/settings/settings-filter-operators";
import { SettingsFilterRows } from "@/features/settings/settings-filter-rows";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsNumberInput } from "@/features/settings/settings-number-input";
import { SettingsRow } from "@/features/settings/settings-row";
import { SettingsTableAppearance } from "@/features/settings/settings-table-appearance";
import { SettingsTableTabs } from "@/features/settings/settings-table-tabs";
import { DraftRecoveryDialog } from "@/features/shell/draft-recovery-dialog";
import { useQueryHistoryStore } from "@/lib/query-history";
import { type CollectCellEdits, useSettingsStore } from "@/lib/settings";
import { isTaskActive, useTasksStore } from "@/lib/tasks";
import { useTransactionStore } from "@/lib/transactions";

const ROW_LIMIT_PRESETS = [50, 100, 500, 1000];
const COLLECT_OPTIONS: { value: CollectCellEdits; label: string }[] = [
  { value: "off", label: "Aus" },
  { value: "production", label: "Nur Produktion" },
  { value: "always", label: "Immer" },
];

export function SettingsDataTab() {
  const {
    easyMode,
    rowLimit,
    queryTimeout,
    transactionsEnabled,
    transactionsPerTable,
    collectCellEdits,
    highlightNullValues,
    setRowLimit,
    setQueryTimeout,
    setTransactionsEnabled,
    setTransactionsPerTable,
    setCollectCellEdits,
    setHighlightNullValues,
  } = useSettingsStore();
  const historyLimit = useQueryHistoryStore((state) => state.retentionLimit);
  const setHistoryLimit = useQueryHistoryStore((state) => state.setRetentionLimit);
  const hasTransactions = useTransactionStore((state) => state.transactions.length > 0);
  const activeTasks = useTasksStore((state) => state.tasks.filter(isTaskActive).length);
  const [recoveryOpen, setRecoveryOpen] = useState(false);

  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">Tabellen & Abfragen</h2>
      <SettingsGroup title="Tabellen">
        <SettingsTableAppearance />
        <SettingsRow settingId="null-values">
          <Switch
            checked={highlightNullValues}
            onCheckedChange={setHighlightNullValues}
            aria-label="NULL-Werte hervorheben"
          />
        </SettingsRow>
        <SettingsRow settingId="row-limit">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              {ROW_LIMIT_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  size="sm"
                  variant={rowLimit === preset ? "secondary" : "outline"}
                  className="h-8 px-2 text-xs"
                  onClick={() => setRowLimit(preset)}
                >
                  {preset}
                </Button>
              ))}
            </div>
            <SettingsNumberInput
              min={10}
              max={5000}
              step={50}
              aria-label="Zeilenlimit"
              value={rowLimit}
              onCommit={setRowLimit}
              className="w-16"
            />
          </div>
        </SettingsRow>
        {!easyMode && <SettingsTableTabs />}
      </SettingsGroup>
      <SettingsGroup title="Filter">
        <SettingsFilterRows />
        <SettingsFilterOperators />
      </SettingsGroup>
      <SettingsGroup title="Änderungen">
        <SettingsRow settingId="transactions">
          <Switch
            checked={transactionsEnabled}
            onCheckedChange={setTransactionsEnabled}
            aria-label="Transaktionen aktivieren"
          />
        </SettingsRow>
        <SettingsRow settingId="transactions-per-table" resetDisabled={hasTransactions}>
          <Switch
            checked={transactionsPerTable}
            onCheckedChange={setTransactionsPerTable}
            disabled={hasTransactions || !transactionsEnabled}
            aria-label="Transaktionen pro Tabelle"
          />
        </SettingsRow>
        <SettingsRow settingId="collect-cell-edits" featureId="settings.data.collect-cell-edits">
          <SegmentedControl
            value={collectCellEdits}
            onChange={setCollectCellEdits}
            label="Zelländerungen sammeln"
            options={COLLECT_OPTIONS}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Abfragen">
        <SettingsRow settingId="timeout">
          <div className="flex items-center gap-2">
            <SettingsNumberInput
              min={5}
              max={300}
              step={5}
              aria-label="Query-Timeout"
              value={queryTimeout}
              onCommit={setQueryTimeout}
              className="w-16"
            />
            <span className="text-xs text-muted-foreground">Sekunden</span>
          </div>
        </SettingsRow>
        <SettingsRow settingId="history-limit">
          <Input
            type="number"
            min={50}
            max={5000}
            step={50}
            aria-label="Query-Verlauf je Verbindung"
            value={historyLimit}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (value >= 50 && value <= 5000) setHistoryLimit(value);
            }}
            className="h-8 w-24 text-xs"
          />
        </SettingsRow>
        <MultiTargetSettingsRow />
      </SettingsGroup>
      <SettingsGroup title="Werkzeuge">
        <SettingsRow settingId="tasks">
          <Button
            variant="outline"
            size="sm"
            onClick={() => useTasksStore.setState({ open: true })}
          >
            Öffnen{activeTasks ? ` (${activeTasks})` : ""}
          </Button>
        </SettingsRow>
        <SettingsRow settingId="drafts">
          <Button variant="outline" size="sm" onClick={() => setRecoveryOpen(true)}>
            Öffnen
          </Button>
          <DraftRecoveryDialog open={recoveryOpen} onOpenChange={setRecoveryOpen} />
        </SettingsRow>
        <SettingsRow settingId="transfer" featureId="settings.data.transfer">
          <Button variant="outline" size="sm" asChild>
            <Link to="/transfer">
              <ArrowRightLeftIcon className="size-3.5" />
              <span>Transfer öffnen</span>
            </Link>
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
