import { Code, FolderPlus, MessageCircle, Users } from "lucide-react";
import { McpGuideCard } from "@/features/mcp/mcp-guide-card";
import { McpGuidePrompt } from "@/features/mcp/mcp-guide-prompt";
import { McpGuideTarget } from "@/features/mcp/mcp-guide-target";
import { GUIDE_PROMPTS } from "@/lib/mcp-guide";

export function McpGuideStart() {
  return (
    <div className="space-y-5">
      <ol className="grid gap-2 sm:grid-cols-2">
        <McpGuideCard number={1} title="Oben links „Cowork“ oder „Code“ wählen">
          <span className="flex items-center gap-5">
            <McpGuideTarget>
              <Users className="size-3.5" />
              Cowork
            </McpGuideTarget>
            <McpGuideTarget>
              <Code className="size-3.5" />
              Code
            </McpGuideTarget>
          </span>
          <span className="mt-2 flex items-center gap-2 text-muted-foreground">
            <MessageCircle className="size-3.5" />
            <span>
              <s>Chat</s> kennt l8db nicht
            </span>
          </span>
        </McpGuideCard>
        <McpGuideCard number={2} title="Falls gefragt: leeren Ordner freigeben">
          <McpGuideTarget>
            <FolderPlus className="size-3.5" />
            Ordner freigeben
          </McpGuideTarget>
        </McpGuideCard>
      </ol>
      <div className="space-y-2">
        <h3 className="text-[13px] font-medium">Frage kopieren und einfügen</h3>
        {GUIDE_PROMPTS.map((prompt) => (
          <McpGuidePrompt key={prompt} text={prompt} />
        ))}
      </div>
    </div>
  );
}
