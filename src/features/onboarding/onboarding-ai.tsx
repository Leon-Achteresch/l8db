import { Server } from "lucide-react";
import { SegmentedControl } from "@/components/motion/segmented-control";
import { ThesvgIcon } from "@/components/provider-logo";
import { Spinner } from "@/components/ui/spinner";
import { aiProviderSvg } from "@/features/ai/ai-provider-icons";
import { useAiAccess } from "@/lib/ai/access";
import { AI_PROVIDERS, useAiStore } from "@/lib/ai/store";
import { OnboardingField } from "./onboarding-field";
import { OnboardingOption } from "./onboarding-option";
import { AI_TOOLS } from "./use-ai-tools";

const TOOLS = AI_TOOLS.map((id) => ({
  id,
  name: AI_PROVIDERS.find((provider) => provider.id === id)?.name ?? id,
  svg: aiProviderSvg(id),
}));

export function OnboardingAi({ found }: { found: string[] | null }) {
  const enabled = useAiAccess((state) => state.enabled);
  const setEnabled = useAiAccess((state) => state.setEnabled);
  const profileId = useAiStore((state) => state.profileId);
  const selectProfile = useAiStore((state) => state.selectProfile);
  const missing = TOOLS.filter(({ id }) => !found?.includes(id));
  const logo = (svg: string | null) =>
    svg ? <ThesvgIcon svg={svg} className="size-4" /> : <Server className="size-4" />;

  return (
    <div className="space-y-6">
      <SegmentedControl
        label="KI"
        value={enabled ? "on" : "off"}
        options={[
          { value: "on", label: "Mit KI" },
          { value: "off", label: "Ohne KI" },
        ]}
        onChange={(value) => setEnabled(value === "on")}
      />
      {enabled && found === null && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Suche KI-Werkzeuge …
        </p>
      )}
      {enabled && found !== null && found.length > 0 && (
        <OnboardingField label="Auf diesem Gerät gefunden">
          <div role="radiogroup" aria-label="KI-Werkzeug" className="space-y-2">
            {TOOLS.filter(({ id }) => found.includes(id)).map(({ id, name, svg }) => (
              <OnboardingOption
                key={id}
                name="onboarding-ai"
                value={id}
                selected={profileId === id}
                onSelect={() => selectProfile(id)}
                icon={logo(svg)}
                title={name}
              />
            ))}
          </div>
        </OnboardingField>
      )}
      {enabled && found !== null && missing.length > 0 && (
        <OnboardingField label="Nicht gefunden">
          <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
            {missing.map(({ id, name, svg }) => (
              <li key={id} className="flex items-center gap-1.5">
                <span className="flex opacity-60 grayscale">{logo(svg)}</span>
                {name}
              </li>
            ))}
          </ul>
        </OnboardingField>
      )}
      {enabled && found?.length === 0 && (
        <p className="text-xs text-muted-foreground">
          Installieren oder einen API-Schlüssel eintragen kannst du später im KI-Chat.
        </p>
      )}
    </div>
  );
}
