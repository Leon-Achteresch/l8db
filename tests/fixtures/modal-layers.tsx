import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../../src/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../src/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../src/components/ui/sheet";
import { Toaster } from "../../src/components/ui/sonner";
import { installFocusRescue } from "../../src/lib/keyboard-nav";
import { behindModal } from "../../src/lib/open-layers";
import "../../src/index.css";

const seen = { confirmed: 0, opened: 0, toast: 0 };
Object.assign(window, {
  __seen: seen,
  __behind: () => behindModal(),
  __toast: () =>
    toast.error("Verbindung unterbrochen", {
      duration: 30_000,
      action: { label: "Details", onClick: () => seen.toast++ },
    }),
});

type Layer = "dialog" | "alertdialog" | "sheet" | null;

function App() {
  const [layer, setLayer] = useState<Layer>(null);
  useEffect(installFocusRescue, []);
  useEffect(() => {
    const open = (event: Event) => setLayer((event as CustomEvent<Layer>).detail);
    window.addEventListener("open-layer", open);
    return () => window.removeEventListener("open-layer", open);
  }, []);
  const change = (open: boolean) => {
    if (!open) setLayer(null);
  };
  const confirm = () => {
    seen.confirmed++;
    setLayer(null);
  };
  return (
    <main className="flex flex-col gap-2 p-40">
      <button type="button" tabIndex={0} onClick={() => seen.opened++}>
        Zeile 1
      </button>
      <button type="button" tabIndex={0} onClick={() => seen.opened++}>
        Zeile 2
      </button>
      <Dialog open={layer === "dialog"} onOpenChange={change}>
        <DialogContent>
          <DialogTitle>Dialog</DialogTitle>
          <DialogDescription>Erfundener Inhalt</DialogDescription>
          <input aria-label="Name" />
          <button type="button" onClick={confirm}>
            Übernehmen
          </button>
        </DialogContent>
      </Dialog>
      <AlertDialog open={layer === "alertdialog"} onOpenChange={change}>
        <AlertDialogContent>
          <AlertDialogTitle>Rückfrage</AlertDialogTitle>
          <AlertDialogDescription>Erfundener Inhalt</AlertDialogDescription>
          <input aria-label="Name" />
          <AlertDialogCancel>Abbrechen</AlertDialogCancel>
          <AlertDialogAction onClick={confirm}>Übernehmen</AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>
      <Sheet open={layer === "sheet"} onOpenChange={change}>
        <SheetContent>
          <SheetTitle>Seitenfeld</SheetTitle>
          <SheetDescription>Erfundener Inhalt</SheetDescription>
          <input aria-label="Name" />
          <button type="button" onClick={confirm}>
            Übernehmen
          </button>
        </SheetContent>
      </Sheet>
      <Toaster />
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
