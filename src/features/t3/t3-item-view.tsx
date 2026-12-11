import {
  Bot,
  ChevronRight,
  CircleAlert,
  FileDiff,
  Info,
  ListTodo,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { Markdown } from "@/components/markdown";
import type { T3Item } from "@/lib/db/t3";
import { cn } from "@/lib/utils";
import { AiMarkdown } from "../ai/ai-markdown";
import { T3RequestCard } from "./t3-request-card";
import { T3StatusIcon } from "./t3-status-icon";

const WORK_ICONS = {
  command: SquareTerminal,
  file: FileDiff,
  tool: Wrench,
  subagent: Bot,
} as const;

export function T3ItemView({ item, threadId }: { item: T3Item; threadId: string }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="ml-8 self-end rounded-2xl bg-muted/70 px-3 py-2 text-[13px] leading-5 whitespace-pre-wrap break-words">
          {item.text}
        </div>
      );
    case "assistant":
      return (
        <div
          className="min-w-0 break-words"
          data-streaming={item.status === "running" || undefined}
        >
          <AiMarkdown source={item.text} />
        </div>
      );
    case "reasoning":
      return item.text ? (
        <details className="group text-[12px] text-muted-foreground">
          <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md py-0.5 hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3 transition-transform group-open:rotate-90" />
            {item.title || "Gedanken"}
          </summary>
          <p className="mt-1 border-l-2 border-muted pl-3 whitespace-pre-wrap">{item.text}</p>
        </details>
      ) : null;
    case "approval":
    case "question":
      return item.open ? (
        <T3RequestCard threadId={threadId} item={item} />
      ) : (
        <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <Info className="size-3.5" />
          {item.kind === "approval" ? item.title : "Rückfrage beantwortet"}
          {item.answer && (
            <span className="truncate text-foreground">
              {Object.values(item.answer).join(" · ")}
            </span>
          )}
        </p>
      );
    case "plan":
      return (
        <div className="rounded-2xl bg-muted/40 p-3 text-[13px]">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ListTodo className="size-3.5" />
            Plan
          </p>
          <Markdown source={item.text} className="text-[13px]" />
        </div>
      );
    case "error":
      return (
        <p className="flex items-start gap-1.5 rounded-lg bg-destructive/10 px-2 py-1.5 text-[12px] text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          {item.text}
        </p>
      );
    case "notice":
      return item.text || item.title ? (
        <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <Info className="size-3.5 shrink-0" />
          <span className="truncate">{item.title || item.text}</span>
        </p>
      ) : null;
    default: {
      const Icon = WORK_ICONS[item.kind];
      const body = item.detail || (item.kind === "command" ? "" : item.text);
      const summary = (
        <>
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-medium">{item.title}</span>
          {item.text && item.kind !== "tool" && (
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
              {item.text}
            </span>
          )}
          <span className="ml-auto">
            <T3StatusIcon status={item.status} running={item.status === "running"} />
          </span>
        </>
      );
      return body ? (
        <details className="group text-[12px]">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
            {summary}
          </summary>
          <pre
            className={cn(
              "mt-1 max-h-64 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-[11px] whitespace-pre-wrap break-words",
            )}
          >
            {body}
          </pre>
        </details>
      ) : (
        <div className="flex items-center gap-1.5 px-1 py-0.5 text-[12px]">{summary}</div>
      );
    }
  }
}
