import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, CornerDownLeft, LoaderCircle, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BugReportDialog } from "@/features/settings/bug-report-dialog";
import { aiEnabled } from "@/lib/ai/access";
import { issueReportsAvailable, reportManualIssue } from "@/lib/db/issues";
import {
  buildManualAttachment,
  draftManualReport,
  MANUAL_MAX_TOKENS,
  MANUAL_SENTENCE_LIMIT,
  MANUAL_SYSTEM_PROMPT,
  type ManualContext,
} from "@/lib/problem-reports/manual";
import { problemReportProfile } from "@/lib/problem-reports/profile";

const ISSUE_URL = /https:\/\/github\.com\/\S+/;

type Phase = "write" | "drafting" | "review" | "sending";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ReportIssueDialog({ open, onOpenChange }: Props) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>("write");
  const [sentence, setSentence] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const context = useRef<ManualContext | null>(null);
  const run = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPhase("write");
    context.current = null;
    void issueReportsAvailable()
      .catch(() => false)
      .then((ready) => {
        if (live) setAvailable(ready);
      });
    void Promise.all([import("@/lib/problem-reports/runtime"), getVersion().catch(() => "")])
      .then(([runtime, version]) => {
        if (live && !context.current)
          context.current = { ...runtime.collectProblemContext(version), now: performance.now() };
      })
      .catch(() => undefined);
    return () => {
      live = false;
      run.current?.abort();
    };
  }, [open]);

  async function draft() {
    const text = sentence.trim();
    if (!text || phase !== "write") return;
    const abort = new AbortController();
    run.current = abort;
    setPhase("drafting");
    try {
      const runtime = await import("@/lib/problem-reports/runtime");
      const captured = context.current ?? {
        ...runtime.collectProblemContext(""),
        now: performance.now(),
      };
      context.current = captured;
      const profile = aiEnabled() ? problemReportProfile() : null;
      const result = await draftManualReport(
        text,
        captured,
        profile
          ? async (payload) =>
              (
                await runtime.completeProblemPrompt(
                  profile,
                  MANUAL_SYSTEM_PROMPT,
                  payload,
                  MANUAL_MAX_TOKENS,
                  abort.signal,
                )
              ).text
          : null,
      );
      if (abort.signal.aborted) return;
      setTitle(result.title);
      setBody(result.body);
      setPhase("review");
    } catch {
      if (!abort.signal.aborted) setPhase("write");
    }
  }

  async function send() {
    if (phase !== "review" || !context.current || !title.trim() || !body.trim()) return;
    const abort = new AbortController();
    run.current = abort;
    setPhase("sending");
    try {
      const answer = await reportManualIssue(title, body, buildManualAttachment(context.current));
      const url = answer.match(ISSUE_URL)?.[0];
      toast.success(
        "Issue erstellt",
        url
          ? {
              action: {
                label: "Öffnen",
                onClick: () => void openUrl(url).catch(() => undefined),
              },
            }
          : undefined,
      );
      if (abort.signal.aborted) return;
      setSentence("");
      onOpenChange(false);
    } catch (error) {
      toast.error(String(error instanceof Error ? error.message : error).slice(0, 300));
      if (!abort.signal.aborted) setPhase("review");
    }
  }

  if (available === false) return <BugReportDialog open={open} onOpenChange={onOpenChange} />;

  const writing = phase === "write" || phase === "drafting";

  return (
    <Dialog open={open && available === true} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Problem melden</DialogTitle>
          <DialogDescription>
            Öffentlich auf GitHub. Ansicht, letzte Klicks und Fehler hängen an.
          </DialogDescription>
        </DialogHeader>

        {writing ? (
          <Textarea
            autoFocus
            rows={3}
            maxLength={MANUAL_SENTENCE_LIMIT}
            aria-label="Was ist kaputt?"
            placeholder="Was ist kaputt? Ein Satz genügt."
            value={sentence}
            disabled={phase === "drafting"}
            onChange={(event) => setSentence(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void draft();
            }}
          />
        ) : (
          <div className="grid min-w-0 gap-2">
            <Input
              aria-label="Titel"
              maxLength={150}
              value={title}
              disabled={phase === "sending"}
              onChange={(event) => setTitle(event.target.value)}
            />
            <Textarea
              aria-label="Beschreibung"
              rows={10}
              className="max-h-[45svh] font-mono text-xs"
              value={body}
              disabled={phase === "sending"}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>
        )}

        <DialogFooter className="sm:justify-between">
          {writing ? (
            <span />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              disabled={phase === "sending"}
              onClick={() => setPhase("write")}
            >
              <ArrowLeft className="size-3.5" />
              Zurück
            </Button>
          )}
          {writing ? (
            <Button
              size="sm"
              disabled={!sentence.trim() || phase === "drafting"}
              onClick={() => void draft()}
            >
              {phase === "drafting" ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <CornerDownLeft className="size-3.5" />
              )}
              Weiter
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={phase === "sending" || !title.trim() || !body.trim()}
              onClick={() => void send()}
            >
              {phase === "sending" ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Send className="size-3.5" />
              )}
              Senden
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
