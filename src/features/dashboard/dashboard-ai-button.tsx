import { SparklesIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { useAiEnabled } from "@/lib/ai/access";
import { useAiStore } from "@/lib/ai/store";

export function DashboardAiButton({
  dashboardName,
  ...props
}: { dashboardName?: string } & Omit<ComponentProps<typeof Button>, "onClick">) {
  if (!useAiEnabled()) return null;
  const target = dashboardName
    ? `im Dashboard „${dashboardName}“ eine moderne, interaktive App`
    : "ein neues Dashboard mit einer modernen, interaktiven App";
  return (
    <Button
      variant="outline"
      {...props}
      onClick={() => useAiStore.getState().draft(`Baue ${target} (React). Sie soll zeigen: `)}
    >
      <SparklesIcon /> Mit KI bauen
    </Button>
  );
}
