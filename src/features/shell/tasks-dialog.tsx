import { AnimatePresence, motion } from "motion/react";
import { useRef } from "react";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { appear } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { type AppTask, clearFinishedTasks, useTasksStore } from "@/lib/tasks";
import { SqlLogPanel } from "./sql-log-panel";
import { TaskRow } from "./task-row";

const NO_TASKS: AppTask[] = [];

export function TasksDialog() {
  const open = useTasksStore((state) => state.open);
  const live = useTasksStore((state) => (state.open ? state.tasks : null));
  const shown = useRef(NO_TASKS);
  if (live) shown.current = live;
  const tasks = live ?? shown.current;
  const sqlLogNew = useHasNewFeatures("tasks.sql-log");
  return (
    <Dialog open={open} onOpenChange={(value) => useTasksStore.setState({ open: value })}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Aufgaben</DialogTitle>
          <DialogDescription>
            Laufende Vorgänge und die letzten 100 Ergebnisse. Ergebnisvorschauen bleiben während
            dieser App-Sitzung verfügbar.
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="tasks" className="min-h-0">
          <TabsList className="w-fit">
            <TabsTrigger value="tasks" className="text-xs">
              Aufgaben
            </TabsTrigger>
            <TabsTrigger value="sql-log" className="gap-1.5 text-xs">
              SQL-Protokoll
              {sqlLogNew && <NewBadge />}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="sql-log">
            <SqlLogPanel />
          </TabsContent>
          <TabsContent value="tasks" className="space-y-3">
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={clearFinishedTasks}>
                Abgeschlossene entfernen
              </Button>
            </div>
            <div className="max-h-[65vh] space-y-3 overflow-auto" aria-live="polite">
              <AnimatePresence initial={false}>
                {tasks.length === 0 && (
                  <motion.p
                    key="presence"
                    {...appear("rise")}
                    className="p-6 text-center text-sm text-muted-foreground"
                  >
                    Noch keine Aufgaben.
                  </motion.p>
                )}
              </AnimatePresence>
              {open && tasks.map((task) => <TaskRow key={task.id} task={task} />)}
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
