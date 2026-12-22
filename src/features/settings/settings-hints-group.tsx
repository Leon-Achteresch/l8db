import { Switch } from "@/components/ui/switch";
import { DISCOVERY_CHANNEL_ROWS } from "@/features/settings/discovery-channel-rows";
import { DiscoverySettingsSlot } from "@/features/settings/discovery-settings-slot";
import { DISCOVERY_SETTINGS_SLOTS } from "@/features/settings/discovery-settings-slots";
import { SettingsDetails } from "@/features/settings/settings-details";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsNewBadges } from "@/features/settings/settings-new-badges";
import { SettingsRow } from "@/features/settings/settings-row";
import { useSettingsStore } from "@/lib/settings";

export function SettingsHintsGroup() {
  const discovery = useSettingsStore((state) => state.discovery);
  const setDiscovery = useSettingsStore((state) => state.setDiscovery);
  const successToasts = useSettingsStore((state) => state.successToasts);
  const setSuccessToasts = useSettingsStore((state) => state.setSuccessToasts);
  const autoFeatureVideos = useSettingsStore((state) => state.autoFeatureVideos);
  const setAutoFeatureVideos = useSettingsStore((state) => state.setAutoFeatureVideos);
  const blogSuggestions = useSettingsStore((state) => state.blogSuggestions);
  const setBlogSuggestions = useSettingsStore((state) => state.setBlogSuggestions);

  return (
    <SettingsGroup title="Hinweise" feature="settings.discovery">
      <SettingsRow settingId="success-toasts">
        <Switch
          checked={successToasts}
          onCheckedChange={setSuccessToasts}
          aria-label="Erfolgsmeldungen"
        />
      </SettingsRow>
      <SettingsNewBadges />
      <SettingsRow settingId="feature-videos">
        <Switch
          checked={autoFeatureVideos}
          onCheckedChange={setAutoFeatureVideos}
          aria-label="Neue Features automatisch zeigen"
        />
      </SettingsRow>
      <SettingsRow settingId="blog-suggestions" featureId="settings.about.blog-suggestions">
        <Switch
          checked={blogSuggestions}
          onCheckedChange={setBlogSuggestions}
          aria-label="Blog-Vorschläge zeigen"
        />
      </SettingsRow>
      <SettingsRow settingId="discovery" featureId="settings.discovery">
        <Switch
          checked={discovery.enabled}
          onCheckedChange={(enabled) => setDiscovery({ enabled })}
          aria-label="Tipps zu Funktionen"
        />
      </SettingsRow>
      <SettingsDetails label="Einzelne Tipps">
        <div data-feature="settings.discovery.channels">
          {DISCOVERY_CHANNEL_ROWS.map((row) => (
            <SettingsRow key={row.channel} title={row.title}>
              <Switch
                checked={discovery.enabled && discovery.channels[row.channel]}
                disabled={!discovery.enabled}
                onCheckedChange={(checked) =>
                  setDiscovery({ channels: { ...discovery.channels, [row.channel]: checked } })
                }
                aria-label={row.title}
              />
            </SettingsRow>
          ))}
        </div>
        {DISCOVERY_SETTINGS_SLOTS.map((slot) => (
          <DiscoverySettingsSlot key={slot.id} slot={slot} />
        ))}
      </SettingsDetails>
    </SettingsGroup>
  );
}
