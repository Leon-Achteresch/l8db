import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { appear } from "@/lib/motion-presets";
import { initOrganization } from "@/lib/organization";
import { useOrganizationStore } from "@/lib/organization-state";

export function OrganizationPanel() {
  const { policy, error } = useOrganizationStore();
  if (!policy?.managed && !error) return null;
  const disabled = policy
    ? [
        !policy.allowAi && "KI",
        !policy.allowExtensions && "Erweiterungen",
        !policy.allowPersonalSync && "persönliche Synchronisation",
        !policy.allowMcp && "MCP",
        policy.allowMcp && !policy.allowMcpWrites && "MCP-Schreibzugriff",
        policy.allowMaskingChanges === false && "Maskierung ändern",
      ].filter(Boolean)
    : [];
  return (
    <SettingsGroup title="Unternehmen">
      <SettingsRow
        title="Unternehmensrichtlinie"
        featureId="settings.general.organization"
        description="Verbindliche Vorgaben deiner IT bleiben auch nach einem Zurücksetzen erhalten."
        stacked
      >
        <div className="space-y-2 text-xs">
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : (
            <>
              <p>{policy?.organization || "Dieser Arbeitsplatz wird von deiner IT verwaltet."}</p>
              <p className="break-all text-muted-foreground">{policy?.path}</p>
              <AnimatePresence initial={false}>
                {policy?.support && (
                  <motion.p key="presence" {...appear("rise")}>
                    Support: {policy.support}
                  </motion.p>
                )}
              </AnimatePresence>
              {policy?.serverKeys?.length ? (
                <p>
                  {policy.serverKeys.length} Vorgaben vom Team-Server ({policy.serverSource})
                </p>
              ) : null}
              <AnimatePresence initial={false}>
                {disabled.length > 0 && (
                  <motion.p key="presence" {...appear("rise")}>
                    Durch die IT gesperrt: {disabled.join(", ")}
                  </motion.p>
                )}
              </AnimatePresence>
            </>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void initOrganization().catch(() => undefined)}
          >
            Richtlinie neu laden
          </Button>
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}
