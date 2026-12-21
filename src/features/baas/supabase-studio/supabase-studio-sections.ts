import type { ComponentType } from "react";
import type { SupabaseProject, SupabaseStudioCapabilities } from "@/lib/db";
import { SupabaseAuthSection } from "./auth/supabase-auth-section";
import { SupabaseDatabaseSection } from "./database/supabase-database-section";
import { SupabaseFunctionsSection } from "./functions/supabase-functions-section";
import { SupabaseLogsSection } from "./logs/supabase-logs-section";
import { SupabaseOverviewSection } from "./overview/supabase-overview-section";
import { SupabasePaymentsSection } from "./payments/supabase-payments-section";
import { SupabasePoliciesSection } from "./policies/supabase-policies-section";
import { SupabaseRealtimeSection } from "./realtime/supabase-realtime-section";
import { SupabaseSettingsSection } from "./settings/supabase-settings-section";
import { SupabaseSqlSection } from "./sql/supabase-sql-section";
import { SupabaseStorageSection } from "./storage/supabase-storage-section";
import {
  SUPABASE_STUDIO_TABS,
  type SupabaseStudioSectionId,
  type SupabaseStudioTab,
} from "./supabase-studio-tabs";
import { SupabaseTablesSection } from "./tables/supabase-tables-section";

export type { SupabaseStudioSectionId } from "./supabase-studio-tabs";

export interface SupabaseStudioSectionProps {
  project: SupabaseProject;
  capabilities: SupabaseStudioCapabilities;
}

export interface SupabaseStudioSection extends SupabaseStudioTab {
  component: ComponentType<SupabaseStudioSectionProps>;
}

const COMPONENTS: Record<SupabaseStudioSectionId, ComponentType<SupabaseStudioSectionProps>> = {
  overview: SupabaseOverviewSection,
  tables: SupabaseTablesSection,
  sql: SupabaseSqlSection,
  database: SupabaseDatabaseSection,
  policies: SupabasePoliciesSection,
  auth: SupabaseAuthSection,
  storage: SupabaseStorageSection,
  functions: SupabaseFunctionsSection,
  realtime: SupabaseRealtimeSection,
  payments: SupabasePaymentsSection,
  logs: SupabaseLogsSection,
  settings: SupabaseSettingsSection,
};

export const SUPABASE_STUDIO_SECTIONS: SupabaseStudioSection[] = SUPABASE_STUDIO_TABS.map(
  (tab) => ({ ...tab, component: COMPONENTS[tab.id] }),
);
