import { ThesvgIcon } from "@/components/provider-logo";
import type { OnboardingTool } from "./onboarding-tools";

export function OnboardingToolLogo({ tool }: { tool: OnboardingTool }) {
  return (
    <span
      aria-hidden
      className="flex size-8 items-center justify-center rounded-lg bg-white p-1 text-sm font-bold text-neutral-900"
    >
      {tool.svg ? <ThesvgIcon svg={tool.svg} className="size-full" /> : tool.label[0]}
    </span>
  );
}
