import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TelemetryExample } from "@/features/usage-consent/telemetry-example";
import { lockedSetting } from "@/lib/organization-state";
import { useSettingsStore } from "@/lib/settings";
import { websiteUrl } from "@/lib/website";

interface Props {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function UsageConsentDialog({ open, onOpenChange }: Props) {
  const required = !onOpenChange;
  const locked = lockedSetting("usageMetrics");
  const block = required ? (event: Event) => event.preventDefault() : undefined;
  const answer = (value: boolean) => {
    useSettingsStore.getState().setUsageMetrics(value);
    onOpenChange?.(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-usage-consent={required ? "required" : "manual"}
        showCloseButton={!required}
        onEscapeKeyDown={block}
        onInteractOutside={block}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
        className="gap-5 sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle className="pr-8 text-base">
            {locked ? "Diese Messwerte gehen an l8db" : "Diese Messwerte an l8db senden?"}
          </DialogTitle>
        </DialogHeader>
        <TelemetryExample />
        <DialogDescription className="text-xs">
          Nie SQL, Tabellennamen, Verbindungsdaten oder Ergebnisse. Ziel: Sentry (EU).{" "}
          <a
            href={websiteUrl("/datenschutz")}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
          >
            Datenschutzerklärung
          </a>
        </DialogDescription>
        {!locked && (
          <DialogFooter>
            <Button variant="secondary" onClick={() => answer(false)}>
              Nicht senden
            </Button>
            <Button onClick={() => answer(true)}>Senden</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
