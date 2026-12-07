import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { teamServerEndSessions, teamServerUsers } from "@/lib/db/team-server";
import { TEAM_ROLES } from "@/lib/team/server";
import { teamErrorText } from "@/lib/team/sync";
import { cn } from "@/lib/utils";

export function TeamServerUsers({ server }: { server: string }) {
  const queryClient = useQueryClient();
  const queryKey = ["team-server-users", server];
  const users = useQuery({
    queryKey,
    queryFn: () => teamServerUsers(server),
    staleTime: 30_000,
  });

  const end = async (id: number, email: string) => {
    if (!window.confirm(`Alle Sitzungen von ${email} beenden?`)) return;
    try {
      const { ended } = await teamServerEndSessions(server, id);
      toast.success(`${ended} Sitzungen beendet`);
      await queryClient.invalidateQueries({ queryKey });
    } catch (error) {
      toast.error(teamErrorText(error));
    }
  };

  if (users.isError)
    return (
      <p role="alert" className="text-destructive">
        {teamErrorText(users.error)}
      </p>
    );
  return (
    <ul aria-label="Benutzer" className="space-y-0.5">
      {users.data?.users.map((user) => (
        <li key={user.id} className="flex h-8 items-center gap-3 rounded-md px-2 hover:bg-muted/40">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              user.sessions > 0 ? "bg-emerald-500" : "bg-muted-foreground/30",
            )}
          />
          <span className="min-w-0 flex-1 truncate">{user.email}</span>
          <span className="hidden text-muted-foreground tabular-nums sm:inline">
            {user.lastLogin ? new Date(user.lastLogin * 1000).toLocaleDateString("de-DE") : "–"}
          </span>
          <Badge variant="secondary">{TEAM_ROLES[user.role] ?? user.role}</Badge>
          <Button
            size="xs"
            variant="ghost"
            disabled={user.sessions === 0}
            onClick={() => void end(user.id, user.email)}
          >
            {user.sessions > 0 ? `${user.sessions} beenden` : "Abgemeldet"}
          </Button>
        </li>
      ))}
    </ul>
  );
}
