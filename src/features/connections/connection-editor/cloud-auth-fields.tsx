import { Cloud } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { SegmentedControl } from "@/components/motion/segmented-control";
import { NewBadge } from "@/components/new-badge";
import { type CloudAuthMode, cloudAuthModes } from "@/lib/connections";
import type { DatabaseKind } from "@/lib/db";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { ConnectionField } from "../connection-field";
import type { CloudAuthDraft } from "./use-cloud-auth-draft";

const LABELS: Record<CloudAuthMode, string> = {
  password: "Passwort",
  aws_iam: "AWS IAM",
  entra: "Entra ID",
  supabase: "Supabase",
};

const TITLES: Partial<Record<CloudAuthMode, string>> = {
  aws_iam: "Kurzlebiges Token aus dem AWS-Profil statt Passwort (RDS, Aurora)",
  entra: "Token über Microsoft Entra ID statt Passwort (Azure)",
  supabase: "Temporäre Rolle über den Supabase-Zugang statt Passwort",
};

export function ConnectionCloudAuthFields({
  kind,
  draft,
}: {
  kind: DatabaseKind;
  draft: CloudAuthDraft;
}) {
  const feature = useNewFeatureVisibility<HTMLDivElement>("connections.editor.cloud-auth");
  const modes = cloudAuthModes(kind).filter(
    (value) => value !== "supabase" || draft.mode === "supabase",
  );
  if (!modes.length) return null;
  const mode = modes.includes(draft.mode) ? draft.mode : "password";
  return (
    <div ref={feature.ref} className="space-y-2">
      <span className="flex items-center gap-2 text-xs font-medium">
        <Cloud className="size-4 text-muted-foreground" /> Anmeldung
        {feature.isNew && <NewBadge />}
      </span>
      <SegmentedControl
        value={mode}
        onChange={draft.setMode}
        label="Anmeldeverfahren"
        options={modes.map((value) => ({ value, label: LABELS[value], title: TITLES[value] }))}
      />
      <AnimatePresence initial={false}>
        {mode === "aws_iam" && (
          <motion.div key="presence" {...appear("rise")} className="grid grid-cols-2 gap-3">
            <ConnectionField
              id="connection-aws-profile"
              label="AWS-Profil (optional)"
              placeholder="default"
              value={draft.awsProfile}
              onChange={(event) => draft.setAwsProfile(event.target.value)}
            />
            <ConnectionField
              id="connection-aws-region"
              label="Region (optional)"
              placeholder="aus Host oder Profil"
              value={draft.awsRegion}
              onChange={(event) => draft.setAwsRegion(event.target.value)}
            />
          </motion.div>
        )}
      </AnimatePresence>
      {mode === "entra" && (
        <ConnectionField
          id="connection-entra-tenant"
          label="Tenant (optional)"
          placeholder="Standard der Azure CLI"
          value={draft.tenant}
          onChange={(event) => draft.setTenant(event.target.value)}
        />
      )}
      <AnimatePresence initial={false}>
        {mode !== "password" && (
          <motion.p
            key="presence"
            {...appear("rise")}
            className="text-[11px] text-muted-foreground"
          >
            {mode === "aws_iam"
              ? "Erzeugt bei jedem Verbindungsaufbau ein RDS-Token (15 Min.) aus deinen AWS-Anmeldedaten. TLS ist dabei Pflicht."
              : mode === "supabase"
                ? "Holt bei jedem Verbindungsaufbau eine temporäre Rolle über deinen Supabase-Zugang. TLS ist dabei Pflicht."
                : "Holt ein Zugriffstoken über die Azure CLI (az login erforderlich). TLS ist dabei Pflicht."}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
