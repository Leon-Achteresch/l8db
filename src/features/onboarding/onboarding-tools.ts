import datagrip from "thesvg/datagrip";
import dbeaver from "thesvg/dbeaver";
import mssql from "thesvg/microsoft-sql-server";
import oracle from "thesvg/oracle";
import type { HotkeyProfileId } from "@/lib/hotkeys";
import { type MigrationTool, migrationTool } from "@/lib/migration/tools";

export type OnboardingToolId = MigrationTool | "ssms";

export interface OnboardingTool {
  id: OnboardingToolId;
  label: string;
  svg?: string;
  keys?: HotkeyProfileId;
  importFrom?: MigrationTool;
}

const importable = (id: MigrationTool, svg?: string): OnboardingTool => {
  const { label, keys } = migrationTool(id);
  return { id, label, svg, keys, importFrom: id };
};

export const ONBOARDING_TOOLS: readonly OnboardingTool[] = [
  importable("toad"),
  importable("sqldeveloper", oracle.svg),
  { id: "ssms", label: "SSMS", svg: mssql.svg, keys: "ssms" },
  importable("dbeaver", dbeaver.svg),
  importable("datagrip", datagrip.svg),
  importable("navicat"),
];
