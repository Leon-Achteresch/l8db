import {
  Activity,
  Code2,
  CreditCard,
  Database,
  FolderOpen,
  LayoutDashboard,
  type LucideIcon,
  Radio,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Table2,
  Users,
} from "lucide-react";
import type { SidebarObjectTab } from "@/features/sidebar/sidebar-object-tabs";
import type { SupabaseStudioCapabilities } from "@/lib/db";

export type SupabaseStudioSectionId =
  | "overview"
  | "tables"
  | "sql"
  | "database"
  | "policies"
  | "auth"
  | "storage"
  | "functions"
  | "realtime"
  | "logs"
  | "payments"
  | "settings";

export interface SupabaseStudioTab {
  id: SupabaseStudioSectionId;
  label: string;
  icon: LucideIcon;
  unavailable: (capabilities: SupabaseStudioCapabilities) => string | null;
  fullBleed?: boolean;
}

const needsSql = (capabilities: SupabaseStudioCapabilities) =>
  capabilities.sql
    ? null
    : "Benötigt einen Secret Key einer selbst gehosteten Instanz oder einen Supabase-Zugangstoken.";

const needsKey = (capabilities: SupabaseStudioCapabilities) =>
  capabilities.data_api ? null : "Benötigt einen Projekt-Key.";

export const SUPABASE_STUDIO_TABS: SupabaseStudioTab[] = [
  {
    id: "overview",
    label: "Übersicht",
    icon: LayoutDashboard,
    unavailable: () => null,
  },
  {
    id: "tables",
    fullBleed: true,
    label: "Tabellen",
    icon: Table2,
    unavailable: (capabilities) =>
      capabilities.sql || capabilities.data_api
        ? null
        : "Benötigt einen Projekt-Key oder SQL-Zugriff.",
  },
  {
    id: "sql",
    label: "SQL",
    icon: SquareTerminal,
    unavailable: needsSql,
  },
  {
    id: "database",
    label: "Datenbank",
    icon: Database,
    unavailable: needsSql,
  },
  {
    id: "policies",
    label: "Richtlinien",
    icon: ShieldCheck,
    unavailable: needsSql,
  },
  {
    id: "auth",
    label: "Auth",
    icon: Users,
    unavailable: (capabilities) =>
      capabilities.service_key ? null : "Benötigt einen Secret oder service_role Key.",
  },
  {
    id: "storage",
    label: "Storage",
    icon: FolderOpen,
    unavailable: needsKey,
  },
  {
    id: "functions",
    label: "Edge Functions",
    icon: Code2,
    unavailable: (capabilities) =>
      capabilities.management || capabilities.data_api ? null : "Benötigt einen Projekt-Key.",
  },
  {
    id: "realtime",
    label: "Realtime",
    icon: Radio,
    unavailable: needsKey,
  },
  {
    id: "payments",
    label: "Zahlungen",
    icon: CreditCard,
    unavailable: (capabilities) =>
      capabilities.management ? null : "Benötigt einen Supabase-Zugangstoken (nur Cloud-Projekte).",
  },
  {
    id: "logs",
    label: "Logs & Leistung",
    icon: Activity,
    unavailable: (capabilities) =>
      capabilities.sql || capabilities.management
        ? null
        : "Benötigt SQL-Zugriff oder einen Supabase-Zugangstoken.",
  },
  {
    id: "settings",
    label: "Einstellungen",
    icon: Settings,
    unavailable: () => null,
  },
];

export function supabaseStudioTabs(
  capabilities: { data?: SupabaseStudioCapabilities; isError: boolean },
  status?: (id: SupabaseStudioSectionId) => SidebarObjectTab["status"],
): SidebarObjectTab[] {
  return SUPABASE_STUDIO_TABS.map((section) => ({
    value: section.id,
    label: section.label,
    status: status?.(section.id),
    icon: section.icon,
    featureScope: `baas.supabase.studio.${section.id}`,
    disabledReason: capabilities.data
      ? section.unavailable(capabilities.data)
      : capabilities.isError
        ? "Studio konnte nicht geladen werden."
        : "Studio wird geladen…",
  }));
}
