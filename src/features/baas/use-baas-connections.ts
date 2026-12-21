import { type UseQueryResult, useQueries, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { type AppwriteProfile, appwriteProfiles } from "@/lib/db/appwrite";
import { type ConvexProfile, convexProfiles } from "@/lib/db/convex";
import { type FirebaseProfile, firebaseProfiles } from "@/lib/db/firebase";
import { type PocketBaseProfile, pocketbaseProfiles } from "@/lib/db/pocketbase";
import { type SupabaseProjectList, supabaseIsConnected, supabaseProjects } from "@/lib/db/supabase";
import type { BaasProvider } from "./baas-providers";

export interface BaasConnection {
  provider: BaasProvider;
  id: string;
  name: string;
  detail: string;
  url?: string;
}

type ProfileResults = [
  UseQueryResult<SupabaseProjectList>,
  UseQueryResult<AppwriteProfile[]>,
  UseQueryResult<PocketBaseProfile[]>,
  UseQueryResult<ConvexProfile[]>,
  UseQueryResult<FirebaseProfile[]>,
];

export function useBaasConnections(
  enabled: boolean | BaasProvider = true,
  staleTime = 0,
): BaasConnection[] {
  const on = (provider: BaasProvider) => enabled === true || enabled === provider;
  const supabase = useQuery({
    queryKey: ["supabase", "connected"],
    queryFn: supabaseIsConnected,
    enabled: on("supabase"),
    staleTime,
  });
  const connected = supabase.data;
  return useQueries({
    queries: [
      {
        queryKey: ["supabase", "projects"],
        queryFn: supabaseProjects,
        enabled: on("supabase") && connected === true,
        staleTime,
      },
      {
        queryKey: ["appwrite", "profiles"],
        queryFn: appwriteProfiles,
        enabled: on("appwrite"),
        staleTime,
      },
      {
        queryKey: ["pocketbase", "profiles"],
        queryFn: pocketbaseProfiles,
        enabled: on("pocketbase"),
        staleTime,
      },
      {
        queryKey: ["convex", "profiles"],
        queryFn: convexProfiles,
        enabled: on("convex"),
        staleTime,
      },
      {
        queryKey: ["firebase", "profiles"],
        queryFn: firebaseProfiles,
        enabled: on("firebase"),
        staleTime,
      },
    ],
    combine: useCallback(
      ([projects, appwrite, pocketbase, convex, firebase]: ProfileResults): BaasConnection[] => {
        const supabaseEmpty = connected === true && projects.data?.projects.length === 0;
        const failures = [
          { provider: "supabase" as const, name: "Supabase", query: projects },
          { provider: "appwrite" as const, name: "Appwrite", query: appwrite },
          { provider: "pocketbase" as const, name: "PocketBase", query: pocketbase },
          { provider: "convex" as const, name: "Convex", query: convex },
          { provider: "firebase" as const, name: "Firebase", query: firebase },
        ].flatMap(({ provider, name, query }) =>
          query.isError
            ? [{ provider, id: "", name, detail: `Fehler: ${String(query.error)}` }]
            : [],
        );
        const cloudError = connected ? projects.data?.cloud_error : null;
        return [
          ...failures,
          ...(cloudError
            ? [
                {
                  provider: "supabase" as const,
                  id: "",
                  name: "Supabase Cloud",
                  detail: `Fehler: ${cloudError}`,
                },
              ]
            : []),
          ...(supabaseEmpty
            ? [
                {
                  provider: "supabase" as const,
                  id: "",
                  name: "Supabase",
                  detail: "Keine Projekte sichtbar",
                },
              ]
            : []),
          ...(connected ? (projects.data?.projects ?? []) : []).map((item) => ({
            provider: "supabase" as const,
            id: item.reference,
            name: item.name,
            detail: item.api_url ?? item.region ?? item.reference,
            url: item.api_url ?? undefined,
          })),
          ...(appwrite.data ?? []).map((item) => ({
            provider: "appwrite" as const,
            id: item.id,
            name: item.name || item.project_id,
            detail: item.endpoint,
          })),
          ...(pocketbase.data ?? []).map((item) => ({
            provider: "pocketbase" as const,
            id: item.id,
            name: item.name || item.endpoint,
            detail: item.endpoint,
          })),
          ...(convex.data ?? []).map((item) => ({
            provider: "convex" as const,
            id: item.id,
            name: item.url ? "Convex (selbst gehostet)" : `Convex-Team ${item.team_id}`,
            detail: item.url ?? `Team ${item.team_id}`,
            url: item.url ?? undefined,
          })),
          ...(firebase.data ?? []).map((item) => ({
            provider: "firebase" as const,
            id: item.projectId,
            name: item.displayName || item.projectId,
            detail: item.projectId,
          })),
        ];
      },
      [connected],
    ),
  });
}
