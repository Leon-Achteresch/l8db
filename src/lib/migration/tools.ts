import type { HotkeyProfileId } from "@/lib/hotkeys";

export type MigrationTool = "toad" | "sqldeveloper" | "dbeaver" | "datagrip" | "navicat";

export interface MigrationToolInfo {
  value: MigrationTool;
  label: string;
  keys?: HotkeyProfileId;
  extension?: string;
  steps?: [string, string][];
}

const LAST: [string, string] = [
  "Datei hierher ziehen",
  "Passwörter fragt l8db beim ersten Öffnen.",
];

export const MIGRATION_TOOLS: readonly MigrationToolInfo[] = [
  {
    value: "toad",
    label: "Toad",
    keys: "toad",
    extension: "xml",
    steps: [
      ["Session › New Connection", "Öffnet das Anmeldefenster in Toad."],
      ["Verbindungen exportieren", "Export-Symbol im Anmeldefenster, dann Datei speichern."],
      LAST,
    ],
  },
  {
    value: "sqldeveloper",
    label: "SQL Developer",
    keys: "sqldeveloper",
    extension: "json",
    steps: [
      ["Rechtsklick auf Oracle Connections", "In der Liste links."],
      ["Export Connections", "Ohne Passwörter genügt."],
      LAST,
    ],
  },
  { value: "dbeaver", label: "DBeaver" },
  { value: "datagrip", label: "DataGrip" },
  { value: "navicat", label: "Navicat" },
];

export const migrationTool = (value: MigrationTool) =>
  MIGRATION_TOOLS.find((tool) => tool.value === value) as MigrationToolInfo;
