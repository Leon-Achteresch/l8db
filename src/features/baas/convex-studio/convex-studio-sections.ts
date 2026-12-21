import type { ComponentType } from "react";
import {
  CONVEX_STUDIO_TABS,
  type ConvexStudioSectionId,
  type ConvexStudioTab,
} from "./convex-studio-tabs";
import { ConvexEnvironmentSection } from "./environment/convex-environment-section";
import { ConvexFilesSection } from "./files/convex-files-section";
import { ConvexFunctionsSection } from "./functions/convex-functions-section";
import { ConvexLogsSection } from "./logs/convex-logs-section";
import { ConvexOverviewSection } from "./overview/convex-overview-section";
import { ConvexSchedulesSection } from "./schedules/convex-schedules-section";
import { ConvexSettingsSection } from "./settings/convex-settings-section";

export type { ConvexStudioSectionId } from "./convex-studio-tabs";

export interface ConvexStudioDeployment {
  profileId: string;
  projectId: number;
  deploymentName: string;
  title: string;
  url: string | null;
  selfHosted: boolean;
}

export interface ConvexStudioSectionProps {
  deployment: ConvexStudioDeployment;
}

export interface ConvexStudioSection extends ConvexStudioTab {
  component?: ComponentType<ConvexStudioSectionProps>;
}

const COMPONENTS: Partial<Record<ConvexStudioSectionId, ComponentType<ConvexStudioSectionProps>>> =
  {
    overview: ConvexOverviewSection,
    functions: ConvexFunctionsSection,
    logs: ConvexLogsSection,
    files: ConvexFilesSection,
    schedules: ConvexSchedulesSection,
    environment: ConvexEnvironmentSection,
    settings: ConvexSettingsSection,
  };

export const CONVEX_STUDIO_SECTIONS: ConvexStudioSection[] = CONVEX_STUDIO_TABS.map((tab) => ({
  ...tab,
  component: COMPONENTS[tab.id],
}));
