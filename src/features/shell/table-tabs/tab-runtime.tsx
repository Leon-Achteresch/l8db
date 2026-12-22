import { Elapsed } from "@/components/elapsed";
import { RUNTIME_VISIBLE_AFTER_MS } from "@/lib/running-query";
import { isTaskActive, useTasksStore } from "@/lib/tasks";

export function TabRuntime({ tabId }: { tabId: string }) {
  const since = useTasksStore(
    (state) => state.tasks.find((task) => task.tabId === tabId && isTaskActive(task))?.startedAt,
  );
  if (since === undefined) return null;
  return (
    <Elapsed
      key={since}
      since={since}
      after={RUNTIME_VISIBLE_AFTER_MS}
      className="text-[11px] text-primary"
    />
  );
}
