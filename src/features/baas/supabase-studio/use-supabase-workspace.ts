import { useNavigate } from "@tanstack/react-router";
import type { SupabaseProject } from "@/lib/db";
import { activateConnectionWithToast } from "@/lib/ssh";
import { useSupabaseDatabase } from "../use-supabase-database";

export type SupabaseWorkspaceTarget = { schema: string; name: string } | "sql" | "home";

export function useSupabaseWorkspace(project: SupabaseProject) {
  const navigate = useNavigate();
  const apiUrl = project.self_hosted ? project.api_url : null;
  const database = useSupabaseDatabase(
    project.reference,
    apiUrl ? { url: apiUrl, name: project.name } : undefined,
  );

  async function open(target: SupabaseWorkspaceTarget, id = database?.id) {
    if (!id || !(await activateConnectionWithToast(id))) return false;
    if (target === "sql") await navigate({ to: "/query" });
    else if (target === "home") await navigate({ to: "/" });
    else
      await navigate({
        to: "/tables/$schema/$table",
        params: { schema: target.schema, table: target.name },
        search: { type: "table" },
      });
    return true;
  }

  return { database, open };
}
