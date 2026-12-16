import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ActivePrompt } from "@/lib/extensions/prompts";
import { presence } from "@/lib/motion-presets";

export function InputBoxDialog({
  prompt,
  resolve,
}: {
  prompt: ActivePrompt;
  resolve: (id: string, value: never) => void;
}) {
  const [value, setValue] = useState(prompt.defaultValue ?? "");
  return (
    <Dialog open onOpenChange={(open) => !open && resolve(prompt.promptId, undefined as never)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">{prompt.title ?? "Eingabe"}</DialogTitle>
        </DialogHeader>
        <AnimatePresence initial={false}>
          {prompt.message && (
            <motion.p
              key="presence"
              {...presence("rise")}
              className="text-sm text-muted-foreground"
            >
              {prompt.message}
            </motion.p>
          )}
        </AnimatePresence>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            resolve(prompt.promptId, value as never);
          }}
        >
          <Input
            autoFocus
            type={prompt.password ? "password" : "text"}
            placeholder={prompt.placeholder}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <DialogFooter className="mt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => resolve(prompt.promptId, undefined as never)}
            >
              Abbrechen
            </Button>
            <Button type="submit">Übernehmen</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
