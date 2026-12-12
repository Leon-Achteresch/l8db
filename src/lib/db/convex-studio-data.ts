import { invoke } from "./core";

export interface ConvexDataTable {
  name: string;
  documents: number | null;
}

export interface ConvexDataTables {
  tables: ConvexDataTable[];
  has_more: boolean;
}

interface Target {
  profileId: string;
  projectId: number;
  deploymentName: string;
}

export const convexDataTables = (target: Target) =>
  invoke<ConvexDataTables>("convex_studio_data_tables", {
    id: target.profileId,
    projectId: target.projectId,
    deploymentName: target.deploymentName,
  });
