import { RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { SegmentedControl } from "@/components/motion/segmented-control";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { UpdateVersionPicker } from "@/features/settings/update-version-picker";
import { SPRING_LAYOUT } from "@/lib/ease";
import { useUpdatePrompt } from "@/lib/hooks/use-update-prompt";
import { type UpdateChannel, useSettingsStore } from "@/lib/settings";
import {
  checkAndPresentUpdate,
  getAppVersion,
  presentUpdate,
  switchUpdateChannel,
} from "@/lib/updater";

type Status =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available" }
  | { kind: "skipped" }
  | { kind: "failed"; message: string };

export function UpdateSection() {
  const { update: pending } = useUpdatePrompt();
  const [status, setStatus] = useState<Status>(() =>
    pending ? { kind: "available" } : { kind: "idle" },
  );
  const [version, setVersion] = useState<string | null>(null);
  const { autoUpdateCheck, autoUpdateInstall, setAutoUpdateCheck, setAutoUpdateInstall } =
    useSettingsStore();
  const skippedUpdateVersion = useSettingsStore((s) => s.skippedUpdateVersion);
  const setSkippedUpdateVersion = useSettingsStore((s) => s.setSkippedUpdateVersion);
  const updateChannel = useSettingsStore((s) => s.updateChannel);
  const isSkipped = Boolean(pending && skippedUpdateVersion === pending.version);

  useEffect(() => {
    if (!pending) return;
    setStatus(
      skippedUpdateVersion === pending.version ? { kind: "skipped" } : { kind: "available" },
    );
  }, [pending, skippedUpdateVersion]);

  useEffect(() => {
    let cancelled = false;
    void getAppVersion().then((v) => {
      if (!cancelled) setVersion(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onCheck(check: () => Promise<unknown> = checkAndPresentUpdate) {
    setStatus({ kind: "checking" });
    try {
      if (await check()) {
        setStatus({ kind: "available" });
      } else {
        setStatus({ kind: "current" });
      }
    } catch {
      setStatus({ kind: "failed", message: "Update-Prüfung fehlgeschlagen" });
    }
  }

  function onChannelChange(channel: UpdateChannel) {
    void onCheck(() => switchUpdateChannel(channel));
  }

  function onShowSkipped() {
    if (!pending) return;
    setSkippedUpdateVersion(null);
    setStatus({ kind: "available" });
    presentUpdate(pending);
  }

  return (
    <SettingsGroup title="Updates">
      <motion.div layout transition={{ layout: SPRING_LAYOUT }}>
        <SettingsRow
          title="Installierte Version"
          description={version ? `l8db ${version}` : "Version wird ermittelt …"}
        >
          <div className="flex items-center gap-3">
            <span role="status" className="text-xs text-muted-foreground">
              {status.kind === "current" ? "Aktuell" : ""}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void onCheck()}
              disabled={status.kind === "checking"}
            >
              <RefreshCw
                className={status.kind === "checking" ? "size-3.5 animate-spin" : "size-3.5"}
              />
              <span>{status.kind === "checking" ? "Prüfe …" : "Nach Updates suchen"}</span>
            </Button>
          </div>
        </SettingsRow>
        {status.kind === "failed" ? (
          <SettingsRow title="Updates" description={status.message}>
            <Button variant="outline" size="sm" onClick={() => void onCheck()}>
              Erneut versuchen
            </Button>
          </SettingsRow>
        ) : null}
        {status.kind === "available" && pending && !isSkipped ? (
          <SettingsRow
            title="Update verfügbar"
            description={`Version ${pending.version} steht bereit.`}
          >
            <Button size="sm" onClick={() => presentUpdate(pending)}>
              Anzeigen
            </Button>
          </SettingsRow>
        ) : null}
        {status.kind === "skipped" && pending ? (
          <SettingsRow
            title="Update übersprungen"
            description={`Version ${pending.version} wird nicht mehr vorgeschlagen.`}
          >
            <Button variant="outline" size="sm" onClick={onShowSkipped}>
              Trotzdem anzeigen
            </Button>
          </SettingsRow>
        ) : null}
        <SettingsRow settingId="update-channel" featureId="settings.about.update-channel">
          <SegmentedControl
            value={updateChannel}
            onChange={onChannelChange}
            label="Update-Kanal"
            options={[
              { value: "stable", label: "Stable" },
              { value: "canary", label: "Canary" },
            ]}
          />
        </SettingsRow>
        <UpdateVersionPicker key={updateChannel} channel={updateChannel} currentVersion={version} />
        <SettingsRow settingId="updates">
          <Switch
            checked={autoUpdateCheck}
            onCheckedChange={setAutoUpdateCheck}
            aria-label="Automatisch nach Updates suchen"
          />
        </SettingsRow>
        <SettingsRow settingId="auto-update-install">
          <Switch
            checked={autoUpdateInstall}
            disabled={!autoUpdateCheck}
            onCheckedChange={setAutoUpdateInstall}
            aria-label="Updates automatisch installieren"
          />
        </SettingsRow>
      </motion.div>
    </SettingsGroup>
  );
}
