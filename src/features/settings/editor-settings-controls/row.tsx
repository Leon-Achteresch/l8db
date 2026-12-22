import type { ReactNode } from "react";
import { SettingsRow } from "@/features/settings/settings-row";
import { SettingsRowInfo } from "@/features/settings/settings-row-info";
import type { NewFeatureId } from "@/lib/new-features";
import { SETTINGS_BY_ID } from "@/lib/settings-catalog";

export function Row({
  settingId,
  featureId,
  title: fallbackTitle,
  description: fallbackDescription,
  compact,
  stacked,
  children,
}: {
  settingId?: string;
  featureId?: NewFeatureId;
  title?: string;
  description?: string;
  compact: boolean;
  stacked?: boolean;
  children: ReactNode;
}) {
  const setting = settingId ? SETTINGS_BY_ID.get(settingId) : undefined;
  const title = setting?.title ?? fallbackTitle ?? "";
  const description = setting?.description ?? fallbackDescription ?? "";
  if (!compact) {
    return (
      <SettingsRow
        settingId={settingId}
        featureId={featureId}
        title={title}
        description={description}
        stacked={stacked}
      >
        {children}
      </SettingsRow>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <div className="flex items-center gap-1 text-xs font-medium">
          {title}
          {setting?.info ? <SettingsRowInfo title={title} info={setting.info} /> : null}
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">{description}</p>
      </div>
      <div className="flex shrink-0 items-center justify-end">{children}</div>
    </div>
  );
}
