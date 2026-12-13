import { ArrowLeft } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { IconButton } from "@/components/icon-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type T3Project, t3Launch } from "@/lib/db/t3";
import { presence } from "@/lib/motion-presets";
import { T3Composer } from "./t3-composer";

export function T3NewThread({
  projects,
  project,
  onProject,
  onBack,
  onStarted,
}: {
  projects: T3Project[];
  project: string | null;
  onProject: (id: string) => void;
  onBack: () => void;
  onStarted: (threadId: string) => void;
}) {
  const [selected, setSelected] = useState(project ?? projects[0]?.id ?? "");
  const root = projects.find((entry) => entry.id === selected)?.root;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <IconButton
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label="Zur Thread-Liste"
          onClick={onBack}
        >
          <ArrowLeft className="size-4" />
        </IconButton>
        <span className="text-[13px] font-medium">Neuer Thread</span>
      </div>
      <div className="flex-1 px-3">
        <Select
          value={selected}
          onValueChange={(value) => {
            setSelected(value);
            onProject(value);
          }}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-full rounded-full border-0 bg-muted/60 text-[12px] shadow-none"
            aria-label="Projekt"
          >
            <SelectValue placeholder="Projekt wählen" />
          </SelectTrigger>
          <SelectContent>
            {projects.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <AnimatePresence initial={false}>
          {root && (
            <motion.p
              key="presence"
              {...presence("rise")}
              className="mt-1.5 truncate px-2 font-mono text-[11px] text-muted-foreground"
            >
              {root}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
      <T3Composer
        placeholder="Was soll der Agent tun?"
        running={false}
        disabled={!selected}
        onSend={async (text) => onStarted(await t3Launch(selected, text))}
      />
    </div>
  );
}
