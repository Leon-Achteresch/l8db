import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/shallow";
import { useConnectionsStore } from "@/lib/connections";
import { ISLAND_TASK_DELAY, type IslandView, useIslandStore } from "@/lib/dynamic-island";
import { connectionEnvironment, environmentInfo } from "@/lib/environments-core";
import { useUpdatePrompt } from "@/lib/hooks/use-update-prompt";
import { RUNTIME_VISIBLE_AFTER_MS, STUCK_TEXT } from "@/lib/running-query";
import { useConnectionSwitch } from "@/lib/ssh";
import { queryTabTitle } from "@/lib/tab-navigation";
import { useTableTabs } from "@/lib/table-tabs";
import {
  type AppTask,
  cancelTask,
  isOwnTask,
  isQueryTask,
  isTaskActive,
  useTasksStore,
} from "@/lib/tasks";
import { useTransactionStore } from "@/lib/transactions";
import { getInstallPercent, subscribeUpdatePrompt } from "@/lib/updater";

const TRANSACTION_COLOR = "#f59e0b";

function oldest(tasks: AppTask[], matches: (task: AppTask) => boolean) {
  const active = tasks.filter((task) => isTaskActive(task) && matches(task));
  const last = active.at(-1);
  return {
    id: last?.id,
    title: last?.title,
    status: last?.status,
    connectionName: last?.connectionName,
    startedAt: last?.startedAt,
    cancellable: last?.cancellable,
    tabId: last?.tabId,
    cancelledAt: last?.cancelledAt,
    forceAt: last?.forceAt,
    stuck: last?.stuck,
    percent: last?.total
      ? Math.min(100, Math.round(((last.progress ?? 0) / last.total) * 100))
      : undefined,
    count: active.length,
  };
}

const isTabQuery = (task: AppTask) => isQueryTask(task) && isOwnTask(task) && Boolean(task.tabId);

function useShownAfter(active: boolean | string | undefined, delay: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(false);
    if (!active) return;
    const timer = window.setTimeout(() => setShown(true), delay);
    return () => window.clearTimeout(timer);
  }, [active, delay]);
  return Boolean(active) && shown;
}

export function useIslandView(): IslandView {
  const installPercent = useSyncExternalStore(
    subscribeUpdatePrompt,
    getInstallPercent,
    getInstallPercent,
  );
  const updateVersion = useUpdatePrompt().update?.version;
  const moment = useIslandStore((state) => state.queue[0]);
  const switching = useConnectionSwitch((state) => state.isSwitching);
  const targetId = useConnectionSwitch((state) => state.targetId);
  const target = useConnectionsStore((state) =>
    state.connections.find((entry) => entry.id === targetId),
  );
  const task = useTasksStore(
    useShallow((state) => oldest(state.tasks, (entry) => !isQueryTask(entry))),
  );
  const query = useTasksStore(useShallow((state) => oldest(state.tasks, isTabQuery)));
  const queryTitle = useTableTabs((state) => queryTabTitle(state.tabs, query.tabId));
  const transactions = useTransactionStore((state) => state.transactions.length);
  const showSwitch = useShownAfter(switching, 250);
  const showTask = useShownAfter(task.id !== undefined, ISLAND_TASK_DELAY);
  const showQuery = useShownAfter(query.id, RUNTIME_VISIBLE_AFTER_MS);

  if (installPercent !== null)
    return {
      key: "update",
      glyph: installPercent > 0 ? { kind: "ring", percent: installPercent } : { kind: "wave" },
      title: installPercent >= 100 ? "Update wird installiert" : "Update wird geladen",
      detail: updateVersion ? `v${updateVersion}` : undefined,
      percent: installPercent > 0 && installPercent < 100 ? installPercent : undefined,
    };
  if (moment) return moment;
  if (showSwitch)
    return {
      key: `switch:${targetId}`,
      glyph: { kind: "wave", color: environmentInfo(connectionEnvironment(target))?.color },
      title: target ? `Verbinde mit ${target.name}` : "Trenne Verbindung",
    };
  if (showQuery && query.id !== undefined) {
    const { id, percent, stuck, cancelledAt } = query;
    const title = queryTitle ?? query.title ?? "";
    const more = query.count + task.count - 1;
    return {
      key: `task:${id}`,
      glyph: stuck
        ? { kind: "cross" }
        : percent === undefined
          ? { kind: "wave" }
          : { kind: "ring", percent },
      title: stuck ? "Lässt sich nicht beenden" : title,
      detail: queryTitle ? undefined : query.connectionName,
      label: stuck ? `Suchen · ${title}: ${STUCK_TEXT[stuck]}` : undefined,
      tone: stuck ? "warning" : undefined,
      since: query.startedAt,
      cancelling:
        !stuck && cancelledAt ? { since: cancelledAt, forceAt: query.forceAt } : undefined,
      more: more || undefined,
      action:
        query.status === "running" && query.cancellable
          ? {
              label: "Abbrechen",
              run: () =>
                void cancelTask(id).catch((failure: unknown) => toast.error(String(failure))),
            }
          : undefined,
    };
  }
  if (showTask && task.id !== undefined) {
    const { percent } = task;
    return {
      key: `task:${task.id}`,
      glyph: percent === undefined ? { kind: "wave" } : { kind: "ring", percent },
      title: task.status === "cancelling" ? "Wird abgebrochen" : (task.title ?? ""),
      detail: task.connectionName,
      since: percent === undefined ? task.startedAt : undefined,
      percent,
      more: task.count > 1 ? task.count - 1 : undefined,
    };
  }
  if (transactions)
    return {
      key: "idle:transaction",
      idle: true,
      glyph: { kind: "dot", color: TRANSACTION_COLOR },
      title: "Suchen",
      label: `Suchen · ${transactions === 1 ? "1 offene Transaktion" : `${transactions} offene Transaktionen`}`,
    };
  return { key: "idle", idle: true, glyph: { kind: "search" }, title: "Suchen" };
}
