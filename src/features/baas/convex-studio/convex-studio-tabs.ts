import {
  CalendarClock,
  Code2,
  FolderOpen,
  KeyRound,
  LayoutDashboard,
  type LucideIcon,
  ScrollText,
  Settings,
  Table2,
} from "lucide-react";
import type { SidebarObjectTab } from "@/features/sidebar/sidebar-object-tabs";

export type ConvexStudioSectionId =
  | "overview"
  | "data"
  | "functions"
  | "logs"
  | "files"
  | "schedules"
  | "environment"
  | "settings";

export interface ConvexStudioTab {
  id: ConvexStudioSectionId;
  label: string;
  icon: LucideIcon;
}

export const CONVEX_STUDIO_TABS: ConvexStudioTab[] = [
  {
    id: "overview",
    label: "Übersicht",
    icon: LayoutDashboard,
  },
  {
    id: "data",
    label: "Daten",
    icon: Table2,
  },
  {
    id: "functions",
    label: "Funktionen",
    icon: Code2,
  },
  {
    id: "logs",
    label: "Logs",
    icon: ScrollText,
  },
  {
    id: "files",
    label: "Dateien",
    icon: FolderOpen,
  },
  {
    id: "schedules",
    label: "Zeitpläne",
    icon: CalendarClock,
  },
  {
    id: "environment",
    label: "Umgebung",
    icon: KeyRound,
  },
  {
    id: "settings",
    label: "Einstellungen",
    icon: Settings,
  },
];

export const CONVEX_STUDIO_SIDEBAR_TABS: SidebarObjectTab[] = CONVEX_STUDIO_TABS.map((section) => ({
  value: section.id,
  label: section.label,
  icon: section.icon,
  featureScope: `baas.convex.studio.${section.id}`,
}));
