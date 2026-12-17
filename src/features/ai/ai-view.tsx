import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { CircleCheck, CircleHelp, CircleX, LoaderCircle } from "lucide";
import { Copy, Download, Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { IconButton } from "@/components/icon-button";
import { NewBadge } from "@/components/new-badge";
import { SidebarNav } from "@/components/primitives/sidebar-nav";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { aiEnabled, requestAiConsent } from "@/lib/ai/access";
import { handleAppRequest } from "@/lib/ai/app-companion";
import { aiAttachable, aiAttachment } from "@/lib/ai/attachments";
import {
  type ChatContextItem,
  contextSuggestions,
  resolveChatContext,
} from "@/lib/ai/chat-context";
import { chatWireMessages, summarizeChat } from "@/lib/ai/chat-history";
import { aiConnections, fastSupported, mergeAiModels } from "@/lib/ai/context";
import {
  AI_DOCUMENT_EXTENSIONS,
  AI_DOCUMENT_LIMIT,
  addAiDocuments,
  aiDocumentFromFile,
  aiDocumentFromPath,
  aiDocumentPath,
  clipboardDocuments,
} from "@/lib/ai/documents";
import { setAiDropHandler } from "@/lib/ai/drop-target";
import { type ChatEditorTarget, handleChatEditorRequest } from "@/lib/ai/editor/chat-edit";
import { editorAiController } from "@/lib/ai/editor/controller";
import { useEditorAiSettings } from "@/lib/ai/editor/settings";
import { AiFigureContext, useAiFigureNumbers } from "@/lib/ai/figures";
import {
  AI_IMAGE_EXTENSIONS,
  AI_IMAGE_LIMIT,
  addAiImages,
  aiImage,
  aiImageFromPath,
  aiImagePath,
  clipboardImages,
} from "@/lib/ai/images";
import { handleChatIssueRequest } from "@/lib/ai/issue";
import { useAiLimits } from "@/lib/ai/limits";
import { handleChatNotebookRequest } from "@/lib/ai/notebook";
import { AI_KNOWLEDGE_PROMPT, AI_RULES_PROMPT } from "@/lib/ai/prompts";
import { aiFigures, aiThreadMarkdown } from "@/lib/ai/result";
import { mergeAiRich, normalizeAiRich } from "@/lib/ai/rich";
import { useAiSetupNeeded } from "@/lib/ai/setup";
import { recordAiSpend, settleAiSpend } from "@/lib/ai/spend";
import { AI_PROVIDERS, type AiSession, aiUploadIds, useAiStore } from "@/lib/ai/store";
import { aiLatestLeaf, aiThread } from "@/lib/ai/thread";
import { mergeAiUsage, summarizeAiUsage } from "@/lib/ai/usage";
import { copyWithToast } from "@/lib/clipboard";
import { isReadOnlyConnection, type SavedConnection, useConnectionsStore } from "@/lib/connections";
import {
  type AiAttachment,
  type AiDocument,
  type AiEvent,
  type AiImage,
  type AiMessage,
  type AiModels,
  type AiStatus,
  aiCancel,
  aiEnvironment,
  aiImagesPrune,
  aiModels,
  aiRespond,
  aiRun,
  aiSkills,
  aiStatus,
} from "@/lib/db/ai";
import { t3Handoff, t3Open } from "@/lib/db/t3";
import { getFunctionDefinition } from "@/lib/db/transactions";
import type { TableInfo } from "@/lib/db/types";
import { databaseFromConnectionString, useDbSelectionStore } from "@/lib/db-selection";
import { isProduction, isProductionLocked } from "@/lib/environments";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { IMPORT_FILE_EXTENSIONS } from "@/lib/import-file";
import { appear, presence } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { useOrganizationStore } from "@/lib/organization-state";
import { useQueryHistoryStore } from "@/lib/query-history";
import { queryTabLabel } from "@/lib/query-tab-title";
import { scrollBehavior } from "@/lib/scroll-behavior";
import { effectiveConnectionString } from "@/lib/ssh";
import { useT3Status } from "@/lib/t3/status";
import { useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import { T3Mark } from "../t3/t3-mark";
import { T3View } from "../t3/t3-view";
import { type AiAccessLevel, AiAccessStrip } from "./ai-access-strip";
import { AiApproval } from "./ai-approval";
import { AiApprovalPicker } from "./ai-approval-picker";
import { AiAttachmentChips } from "./ai-attachment-chips";
import { AiBanner } from "./ai-banner";
import { AiCapabilities } from "./ai-capabilities";
import { AiChatIcon } from "./ai-chat-icon";
import { AiComposerFrame } from "./ai-composer-frame";
import { AiContext } from "./ai-context";
import { AiContextChips } from "./ai-context-chips";
import { AiDocumentChips } from "./ai-document-chips";
import { AiEmptyHero } from "./ai-empty-hero";
import { AiFastToggle } from "./ai-fast-toggle";
import { AiImageChips } from "./ai-image-chips";
import { AiIssueIntro } from "./ai-issue-intro";
import { AiKnowledgeDialog } from "./ai-knowledge-dialog";
import { AiMentionChips } from "./ai-mention-chips";
import { AiMentionList } from "./ai-mention-list";
import { AiOnboarding } from "./ai-onboarding";
import { AiPanelHeader } from "./ai-panel-header";
import { AiPanelTabs } from "./ai-panel-tabs";
import { AiPlusActions } from "./ai-plus-actions";
import { AiProductionConfirmDialog } from "./ai-production-confirm-dialog";
import { AiProviderPicker } from "./ai-provider-picker";
import { AiQueue } from "./ai-queue";
import { AiReasoningPicker } from "./ai-reasoning-picker";
import { AiResultsShelf } from "./ai-results-shelf";
import { AiSettings } from "./ai-settings";
import { AiSuggestions } from "./ai-suggestions";
import { AiTranscript } from "./ai-transcript";
import { AiUsage } from "./ai-usage";
import { ChatApp } from "./beui/agents/chat-app";
import { PromptInput } from "./beui/agents/prompt-input";
import { createFrameCoalescer } from "./frame-coalescer";
import { useAiViewState } from "./use-ai-view-state";

let imagesPruned = false;

export function AiView({ fullPage = false }: { fullPage?: boolean }) {
  const navigate = useNavigate();
  const router = useRouter();
  const state = useAiViewState();
  const actions = useAiStore.getState();
  const profile = state.profiles.find((entry) => entry.id === state.profileId) ?? state.profiles[0];
  const connections = useConnectionsStore((value) => value.connections);
  const activeId = useConnectionsStore((value) => value.activeId);
  const sessions = state.sessions.filter((entry) => !entry.deleted);
  const session = sessions.find((entry) => entry.id === state.sessionId);
  const [cwd, setCwd] = useState("");
  const [prompt, setPrompt] = useState("");
  const [panelView, setView] = useState<"chat" | "settings" | "history" | "t3">("chat");
  const t3 = useT3Status();
  const [t3Thread, setT3Thread] = useState<string | null>(null);
  const minimized = state.minimized && !fullPage;
  const view = minimized || (fullPage && panelView === "history") ? "chat" : panelView;
  const [panelTab, setPanelTab] = useState<"chat" | "results">("chat");
  const [focused, setFocused] = useState<string | null>(null);
  const [wide, setWide] = useState(false);
  const [models, setModels] = useState<AiModels>({ models: [] });
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [skills, setSkills] = useState<{ name: string; path: string }[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedServers, setSelectedServers] = useState<string[]>([]);
  const [mentionState, setMentioned] = useState<string[]>([]);
  const mentioned = mentionState.filter((id) => id !== activeId);
  const [contextItems, setContextItems] = useState<ChatContextItem[]>([]);
  const [editorContext, setEditorContext] = useState(true);
  const editorTabId = useRouterState({
    select: (routerState) => /^\/query\/([^/]+)/.exec(routerState.location.pathname)?.[1],
  });
  const editorTabTitle = useTableTabs((tabsState) => {
    const id = editorTabId ? decodeURIComponent(editorTabId) : null;
    const tab = tabsState.tabs.find((entry) => entry.kind === "query" && entry.id === id);
    return tab?.kind === "query" ? queryTabLabel(tab) || "Abfrage" : null;
  });
  const editorTab: ChatContextItem | null =
    editorContext && editorTabTitle !== null
      ? { id: "tab", kind: "tab", label: `Editor: ${editorTabTitle}` }
      : null;
  const contextFeature = useNewFeatureVisibility<HTMLDivElement>(
    contextItems.length
      ? "ai.chat.context-mentions"
      : editorTab
        ? "ai.chat.editor-context"
        : undefined,
  );

  const [allowWrites, setAllowWrites] = useState(false);
  const [allowDdl, setAllowDdl] = useState(false);
  const [productionGrant, setProductionGrant] = useState<{
    id: string;
    level: "write" | "ddl";
    sessionId: string | null;
  } | null>(null);
  const [productionConfirm, setProductionConfirm] = useState<{
    id: string;
    name: string;
    level: "write" | "ddl";
    sessionId: string | null;
  } | null>(null);
  const accessCap = (connection: SavedConnection | undefined) =>
    !connection || !isProduction(connection)
      ? "ddl"
      : productionGrant?.id === connection.id && productionGrant.sessionId === (session?.id ?? null)
        ? productionGrant.level
        : "read";
  const [runId, setRunId] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<AiEvent[]>([]);
  const [queue, setQueue] = useState<
    {
      id: string;
      text: string;
      attachments: AiAttachment[];
      images: AiImage[];
      documents: AiDocument[];
      context: ChatContextItem[];
    }[]
  >([]);
  const [attachments, setAttachments] = useState<AiAttachment[]>([]);
  const [images, setImages] = useState<AiImage[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [documents, setDocuments] = useState<AiDocument[]>([]);
  const [reading, setReading] = useState(0);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const queryClient = useQueryClient();
  const plusNew = useHasNewFeatures("ai.chat.plus");
  const [metadata, setMetadata] = useState<Record<string, unknown>>({});
  const [usage, setUsage] = useState<Record<string, unknown>>({});
  const [runStatus, setRunStatus] = useState("");
  const [revision, setRevision] = useState(0);
  const discovery = useRef(0);
  const discoveryProfile = useMemo(
    () => ({
      id: profile.id,
      provider: profile.provider,
      binary: profile.binary,
      home: profile.home,
      endpoint: profile.endpoint,
      model: "",
      effort: "",
      mode: "",
      revision,
    }),
    [profile.id, profile.provider, profile.binary, profile.home, profile.endpoint, revision],
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const run = useRef<string | null>(null);
  const appController = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      appController.current?.abort();
      if (run.current && !aiEnabled()) void aiCancel(run.current).catch(() => undefined);
    },
    [],
  );
  const afterTool = useRef(false);
  const stopping = useRef(false);
  const approvalTitles = useRef(new Map<string, string>());
  const liveSession = useRef<AiSession | null>(null);
  const usageRef = useRef<Record<string, unknown>>({});
  const features = useNewFeatureVisibility<HTMLElement>("ai.chat");
  const minimizeFeature = useNewFeatureVisibility<HTMLDivElement>(
    !fullPage && !minimized ? "ai.chat.minimize" : undefined,
  );
  const t3Feature = useNewFeatureVisibility<HTMLSpanElement>(
    t3.status?.installed ? "ai.t3" : undefined,
  );
  const handoffFeature = useNewFeatureVisibility<HTMLDivElement>(
    t3.status?.running ? "ai.t3.handoff" : undefined,
  );
  const titleFeature = useNewFeatureVisibility<HTMLSpanElement>(
    session?.icon && !minimized ? "ai.chat.title" : undefined,
  );
  const historyFeature = useNewFeatureVisibility<HTMLDivElement>(
    fullPage || view === "history" ? "ai.history" : undefined,
  );
  const provider = AI_PROVIDERS.find((entry) => entry.id === profile.provider) ?? AI_PROVIDERS[0];
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const [setupNeeded, setSetupNeeded, readyIds] = useAiSetupNeeded(state.open || fullPage);
  const autoPick = useRef(true);
  useEffect(() => {
    if (!autoPick.current || !readyIds.length) return;
    autoPick.current = false;
    if (!readyIds.includes(profile.id) && !session && !run.current)
      useAiStore.getState().selectProfile(readyIds[0]);
  }, [readyIds, profile.id, session]);
  const asideRef = useRef<HTMLElement | null>(null);
  const featureRef = features.ref;
  const setAside = useCallback(
    (element: HTMLElement | null) => {
      asideRef.current = element;
      featureRef(element);
    },
    [featureRef],
  );
  useEffect(() => {
    const element = asideRef.current;
    if (!fullPage || !element) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 1040));
    observer.observe(element);
    return () => observer.disconnect();
  }, [fullPage]);
  const addFiles = useCallback(async (paths: string[]) => {
    const results = await Promise.allSettled(paths.map((path) => aiAttachment(path)));
    const added = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    for (const result of results)
      if (result.status === "rejected") toast.error(`Datei nicht lesbar: ${String(result.reason)}`);
    setAttachments((files) =>
      [...files, ...added.filter((file) => !files.some((entry) => entry.path === file.path))].slice(
        0,
        10,
      ),
    );
    input.current?.focus();
  }, []);
  const addImages = useCallback(async (pending: Promise<AiImage>[]) => {
    setPreparing((count) => count + pending.length);
    const results = await Promise.allSettled(pending);
    setPreparing((count) => count - pending.length);
    for (const result of results)
      if (result.status === "rejected") toast.error(`Bild nicht lesbar: ${String(result.reason)}`);
    const added = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    setImages((current) => addAiImages(current, added));
    input.current?.focus();
  }, []);
  const addDocuments = useCallback(async (pending: Promise<AiDocument>[]) => {
    setReading((count) => count + pending.length);
    const results = await Promise.allSettled(pending);
    setReading((count) => count - pending.length);
    for (const result of results)
      if (result.status === "rejected")
        toast.error(`Dokument nicht lesbar: ${String(result.reason)}`);
    const added = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    setDocuments((current) => addAiDocuments(current, added));
    input.current?.focus();
  }, []);
  const room = AI_IMAGE_LIMIT - images.length - preparing;
  const fitting = <T,>(candidates: T[]) => {
    if (candidates.length > room) toast.info(`Höchstens ${AI_IMAGE_LIMIT} Bilder pro Nachricht`);
    return candidates.slice(0, Math.max(0, room));
  };
  const documentRoom = AI_DOCUMENT_LIMIT - documents.length - reading;
  const fittingDocuments = <T,>(candidates: T[]) => {
    if (candidates.length > documentRoom)
      toast.info(`Höchstens ${AI_DOCUMENT_LIMIT} Dokumente pro Nachricht`);
    return candidates.slice(0, Math.max(0, documentRoom));
  };
  const addPaths = (paths: string[]) => {
    const pictures = paths.filter(aiImagePath);
    const files = paths.filter((path) => !aiImagePath(path) && aiAttachable(path));
    const texts = paths.filter(
      (path) => !aiImagePath(path) && !aiAttachable(path) && aiDocumentPath(path),
    );
    if (pictures.length) void addImages(fitting(pictures).map(aiImageFromPath));
    if (files.length) void addFiles(files);
    if (texts.length) void addDocuments(fittingDocuments(texts).map(aiDocumentFromPath));
    return pictures.length + files.length + texts.length > 0;
  };
  const dropPaths = useRef(addPaths);
  dropPaths.current = addPaths;
  const pickFiles = () =>
    void openDialog({
      multiple: true,
      directory: false,
      filters: [
        {
          name: "Daten, Bilder und Dokumente",
          extensions: [
            ...new Set([
              ...Object.values(IMPORT_FILE_EXTENSIONS).flat(),
              ...AI_IMAGE_EXTENSIONS,
              ...AI_DOCUMENT_EXTENSIONS,
            ]),
          ],
        },
      ],
    }).then((picked) => {
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (paths.length) addPaths(paths);
    });
  const visible = (state.open || fullPage) && !minimized;
  useEffect(() => {
    if (!visible) return;
    return setAiDropHandler((paths, x, y) => {
      const rect = asideRef.current?.getBoundingClientRect();
      if (!rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;
      return dropPaths.current(paths);
    });
  }, [visible]);
  useEffect(() => {
    if (imagesPruned) return;
    imagesPruned = true;
    void aiUploadIds()
      .then((ids) => ids && aiImagesPrune(ids))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    void aiEnvironment()
      .then((environment) => setCwd(environment.cwd))
      .catch((error) => setError(String(error)));
  }, []);
  useEffect(() => {
    if (run.current) return;
    if ((!state.open && !fullPage) || !cwd.trim()) {
      setLoading(false);
      return;
    }
    const token = ++discovery.current;
    setLoading(true);
    setError("");
    setStatus(null);
    setModels({ models: [] });
    const timer = setTimeout(() => {
      void Promise.allSettled([
        aiStatus(discoveryProfile),
        aiModels(discoveryProfile, cwd),
        aiSkills(cwd, discoveryProfile),
      ]).then((results) => {
        if (token !== discovery.current) return;
        const [statusResult, modelsResult, skillsResult] = results;
        if (statusResult.status === "fulfilled") setStatus(statusResult.value);
        else setError(String(statusResult.reason));
        if (modelsResult.status === "fulfilled") {
          setModels(mergeAiModels({ models: [] }, { ...modelsResult.value }));
          setMetadata({ ...modelsResult.value });
        } else setError(String(modelsResult.reason));
        if (skillsResult.status === "fulfilled") setSkills(skillsResult.value);
        else setSkills([]);
        setLoading(false);
      });
    }, 300);
    return () => {
      clearTimeout(timer);
      discovery.current++;
    };
  }, [discoveryProfile, cwd, state.open, fullPage]);
  const modelScoped = Boolean(
    models.configOptions?.some(
      (option) =>
        option &&
        typeof option === "object" &&
        ((option as Record<string, unknown>).category === "model" ||
          (option as Record<string, unknown>).id === "model"),
    ),
  );
  const probedModel = useRef("");
  useEffect(() => {
    if (loading) probedModel.current = "";
    if (loading || !modelScoped || run.current || probedModel.current === profile.model) return;
    const model = profile.model;
    let live = true;
    const timer = setTimeout(() => {
      void aiModels({ ...discoveryProfile, model }, cwd)
        .then((result) => {
          if (!live || !Array.isArray(result.configOptions)) return;
          probedModel.current = model;
          setModels((current) => ({ ...current, configOptions: result.configOptions }));
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [loading, modelScoped, profile.model, discoveryProfile, cwd]);
  useEffect(() => {
    if ((state.open || fullPage) && view === "chat") input.current?.focus();
  }, [state.open, view, fullPage]);
  const resetContext = () => {
    setSelectedSkills([]);
    setSelectedServers([]);
    setMentioned([]);
    setContextItems([]);
    setApprovals([]);
    setUsage({});
    setAllowWrites(false);
    setAllowDdl(false);
    setProductionGrant(null);
    setAttachments([]);
    setImages([]);
    setDocuments([]);
  };
  const resolve = (id: string) =>
    setApprovals((entries) => entries.filter((entry) => String(entry.data.id) !== id));
  const [liveFrame] = useState(() =>
    createFrameCoalescer(() => {
      if (!liveSession.current) return;
      liveSession.current = {
        ...liveSession.current,
        updatedAt: Math.max(Date.now(), liveSession.current.updatedAt + 1),
      };
      useAiStore.getState().saveSession(liveSession.current);
    }),
  );
  const saveLive = liveFrame.now;
  useEffect(() => () => liveFrame.flush(), [liveFrame]);
  const thread = useMemo(() => aiThread(session), [session]);
  const figures = useMemo(() => aiFigures(thread), [thread]);
  const shelf = fullPage && wide && thread.length > 0;
  const focusTimer = useRef<number | undefined>(undefined);
  const figureNumbers = useAiFigureNumbers(figures);
  const figureScope = useMemo(
    () => ({
      numbers: figureNumbers,
      shelf,
      focused,
      focus: (id: string) => {
        document
          .getElementById(`ai-shelf-${id}`)
          ?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
        setFocused(id);
        window.clearTimeout(focusTimer.current);
        focusTimer.current = window.setTimeout(() => setFocused(null), 1800);
      },
    }),
    [figureNumbers, shelf, focused],
  );
  const tab = figures.length && !fullPage ? panelTab : "chat";
  const updateLast = (change: (message: AiMessage) => AiMessage) => {
    if (!liveSession.current) return;
    const messages = [...liveSession.current.messages];
    messages[messages.length - 1] = change(messages[messages.length - 1]);
    liveSession.current = { ...liveSession.current, messages };
    liveFrame.schedule();
  };
  const runTurn = async (history: AiMessage[], user?: AiMessage, onStart?: () => void) => {
    const turn = user ? [...history, user] : history;
    if (!turn.length || run.current) return;
    if (!(await requestAiConsent(profile)) || run.current) return;
    setError("");
    const id = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    const assistant: AiMessage = {
      id: assistantId,
      parentId: turn[turn.length - 1].id ?? null,
      role: "assistant",
      text: "",
      createdAt: Date.now(),
    };
    const base = session ?? {
      id: crypto.randomUUID(),
      title: turn[0].text.slice(0, 70),
      profileId: profile.id,
      nativeId: null,
      cwd,
      messages: [],
      connectionIds: [],
      updatedAt: Date.now(),
    };
    const resume =
      user &&
      base.nativeId &&
      (base.nativeLeafId ?? base.messages[base.messages.length - 1]?.id) === history.at(-1)?.id
        ? base.nativeId
        : null;
    let synced = Boolean(resume);
    run.current = id;
    appController.current?.abort();
    const appSignal = new AbortController();
    appController.current = appSignal;
    stopping.current = false;
    afterTool.current = false;
    try {
      const current = useConnectionsStore.getState();
      const selection = useDbSelectionStore.getState();
      const cap = accessCap(current.connections.find((entry) => entry.id === current.activeId));
      const selected = aiConnections(
        current.connections,
        current.activeId,
        mentioned,
        selection.databaseByConnection,
        selection.schemaByConnection,
        productionGrant?.id === current.activeId ? productionGrant.id : null,
      );
      const files = [
        ...new Map(
          turn.flatMap((message) => message.attachments ?? []).map((file) => [file.path, file]),
        ).values(),
      ].slice(-10);
      const next: AiSession = {
        ...base,
        cwd,
        failed: undefined,
        usageRequestedModel: profile.model,
        connectionIds: selected.map((connection) => connection.id),
        messages: [...base.messages, ...(user ? [user] : []), assistant],
        leafId: assistant.id,
        updatedAt: Date.now(),
      };
      liveSession.current = next;
      actions.saveSession(next);
      actions.selectSession(next.id);
      if (!session)
        setProductionGrant((grant) =>
          grant && grant.sessionId === null ? { ...grant, sessionId: next.id } : grant,
        );
      onStart?.();
      setRunId(id);
      setApprovals([]);
      setUsage({});
      usageRef.current = {};
      liveSession.current = { ...next, usage: {}, usageModel: profile.model };
      setRunStatus("Startet …");
      const wire = chatWireMessages(turn, base.summary);
      if (wire.summarizeUpTo) {
        const sessionId = next.id;
        void summarizeChat(turn, wire.summarizeUpTo, profile)
          .then((summary) => {
            const stored = useAiStore.getState().sessions.find((entry) => entry.id === sessionId);
            if (!summary || !stored) return;
            if (liveSession.current?.id === sessionId)
              liveSession.current = { ...liveSession.current, summary };
            actions.saveSession({ ...stored, summary, updatedAt: Date.now() });
          })
          .catch(() => undefined);
      }
      await aiRun(
        {
          runId: id,
          profile: { ...profile, fast: Boolean(profile.fast) && fastSupported(profile, models) },
          cwd,
          sessionId: resume,
          messages: wire.messages,
          connections: selected,
          activeId: current.activeId,
          skills: selectedSkills.filter((path) => skills.some((skill) => skill.path === path)),
          servers: state.servers.filter(
            (server) => !server.deleted && selectedServers.includes(server.id),
          ),
          allowWrites: allowWrites && cap !== "read",
          allowDdl: allowDdl && cap === "ddl",
          attachments: files,
        },
        (event) => {
          if (run.current !== id) return;
          if (event.kind !== "status")
            setRunStatus((status) => (status === "Startet …" ? "" : status));
          const blocks = normalizeAiRich(event);
          if (blocks.length)
            updateLast((last) => ({
              ...last,
              rich: mergeAiRich(last.rich, blocks, last.text.length, Date.now()),
            }));
          if (event.kind === "text") {
            updateLast((last) => ({
              ...last,
              text:
                last.text +
                (afterTool.current && last.text && !last.text.endsWith("\n") ? "\n\n" : "") +
                String(event.data.delta ?? ""),
            }));
            afterTool.current = false;
          } else if (event.kind === "reasoning")
            updateLast((last) => ({
              ...last,
              reasoning: (last.reasoning ?? "") + String(event.data.delta ?? ""),
            }));
          else if (event.kind === "tool") {
            afterTool.current = true;
            if (event.data.name === "import_file" && event.data.status === "completed")
              void queryClient.invalidateQueries({ queryKey: ["tables"] });
          } else if (event.kind === "editor") {
            const requestId = String(event.data.id);
            void handleChatEditorRequest(event.data.details, editorTarget())
              .catch((reason) => ({ ok: false, text: String(reason) }))
              .then((answer) => aiRespond(id, requestId, answer))
              .catch(() => undefined);
          } else if (event.kind === "app") {
            const requestId = String(event.data.id);
            void handleAppRequest(event.data.details, {
              signal: appSignal.signal,
              openDocs: (path) => navigate({ to: "/docs", search: { path } }),
              setTitle: (title, icon) => {
                if (!liveSession.current) return;
                liveSession.current = {
                  ...liveSession.current,
                  title,
                  icon: icon ?? liveSession.current.icon,
                };
                saveLive();
              },
            })
              .catch((reason) => ({ ok: false, text: String(reason) }))
              .then((answer) => aiRespond(id, requestId, answer))
              .catch(() => undefined);
          } else if (event.kind === "notebook") {
            const requestId = String(event.data.id);
            void handleChatNotebookRequest(event.data.details, () => navigate({ to: "/notebook" }))
              .catch((reason) => ({ ok: false, text: String(reason) }))
              .then((answer) => aiRespond(id, requestId, answer))
              .catch(() => undefined);
          } else if (event.kind === "issue") {
            const requestId = String(event.data.id);
            void handleChatIssueRequest(
              turn.filter((message) => message.role === "user").map((message) => message.text),
            )
              .catch(() => ({ diagnostics: "", screenshot: null }))
              .then((answer) => aiRespond(id, requestId, answer))
              .catch(() => undefined);
          } else if (event.kind === "approval" || event.kind === "input") {
            liveFrame.flush();
            approvalTitles.current.set(
              String(event.data.id),
              String(event.data.title ?? "Agent-Entscheidung"),
            );
            setApprovals((entries) => [
              ...entries.filter((entry) => entry.data.id !== event.data.id),
              event,
            ]);
          } else if (event.kind === "approvalResolved") {
            const approvalTitle = approvalTitles.current.get(String(event.data.id));
            updateLast((last) => ({
              ...last,
              rich: mergeAiRich(
                last.rich,
                [
                  {
                    type: "decision",
                    id: String(event.data.id),
                    title: String(approvalTitle ?? "Agent-Entscheidung"),
                    outcome:
                      typeof event.data.allowed === "boolean"
                        ? event.data.allowed
                          ? "allowed"
                          : "denied"
                        : "answered",
                  },
                ],
                last.text.length,
              ),
            }));
            resolve(String(event.data.id));
          } else if (event.kind === "session" && liveSession.current) {
            synced = true;
            liveSession.current = {
              ...liveSession.current,
              nativeId: String(event.data.sessionId),
            };
            saveLive();
          } else if (event.kind === "metadata") {
            setMetadata((previous) => ({ ...previous, ...event.data }));
            setModels((previous) => mergeAiModels(previous, event.data));
            const nativeModel = typeof event.data.model === "string" ? event.data.model : undefined;
            if (nativeModel && liveSession.current && !profile.model) {
              liveSession.current = { ...liveSession.current, usageModel: nativeModel };
              saveLive();
            }
          } else if (event.kind === "usage") {
            useAiLimits.getState().capture(profile.id, event.data);
            usageRef.current = mergeAiUsage(usageRef.current, event.data);
            setUsage(usageRef.current);
            if (liveSession.current) {
              liveSession.current = { ...liveSession.current, usage: usageRef.current };
              saveLive();
            }
          } else if (event.kind === "status") setRunStatus(String(event.data.status ?? ""));
          else if (event.kind === "notice") toast.info(String(event.data.message ?? ""));
          else if (event.kind === "error") {
            if (liveSession.current) liveSession.current = { ...liveSession.current, failed: true };
            updateLast((last) => ({
              ...last,
              error: String(event.data.message ?? "Agent fehlgeschlagen."),
            }));
            liveFrame.flush();
          }
        },
      );
    } catch (error) {
      if (liveSession.current?.leafId === assistantId) {
        liveSession.current = { ...liveSession.current, failed: true };
        updateLast((last) => ({ ...last, error: String(error) }));
      } else setError(String(error));
    } finally {
      if (liveSession.current?.leafId === assistantId) {
        const model = liveSession.current.usageModel ?? profile.model;
        const settled = settleAiSpend(
          summarizeAiUsage(
            usageRef.current,
            { ...profile, model },
            { requestedModel: profile.model },
            [],
          ),
          liveSession.current,
        );
        updateLast((last) => ({
          ...last,
          durationMs: Date.now() - (last.createdAt ?? Date.now()),
          ...(stopping.current ? { stopped: true } : {}),
          ...(settled ? { spend: settled.delta } : {}),
        }));
        if (synced) liveSession.current = { ...liveSession.current, nativeLeafId: assistantId };
        if (settled) {
          liveSession.current = {
            ...liveSession.current,
            spend: settled.spend,
            spendSeen: settled.spendSeen,
          };
          recordAiSpend(model || profile.provider, settled.delta);
        }
        saveLive();
      }
      run.current = null;
      setRunId(null);
      setApprovals([]);
      setRunStatus("");
      input.current?.focus();
    }
  };
  const currentQueryTab = () => {
    const match = /^\/query\/([^/]+)/.exec(router.state.location.pathname);
    const tab = match
      ? useTableTabs
          .getState()
          .tabs.find((entry) => entry.kind === "query" && entry.id === decodeURIComponent(match[1]))
      : undefined;
    return tab?.kind === "query" ? tab : null;
  };
  const currentTabSql = () => {
    const tab = currentQueryTab();
    return tab ? (editorAiController(tab.id)?.text() ?? tab.sql) : null;
  };
  const openQueryTab = (sql: string, title: string) => {
    const tabId = useTableTabs.getState().openQueryTabWithSql(sql, title.slice(0, 40));
    if (router.state.location.pathname === "/ai") useAiStore.getState().setOpen(true);
    void navigate({ to: "/query/$id", params: { id: tabId } });
    return tabId;
  };
  const editorTarget = (): ChatEditorTarget => ({
    tabs: () =>
      useTableTabs
        .getState()
        .tabs.flatMap((tab) =>
          tab.kind === "query" ? [{ id: tab.id, title: queryTabLabel(tab), sql: tab.sql }] : [],
        ),
    visibleId: () => currentQueryTab()?.id ?? null,
    controller: (tabId) => editorAiController(tabId),
    show: async (tabId) => {
      if (currentQueryTab()?.id !== tabId) {
        if (router.state.location.pathname === "/ai") useAiStore.getState().setOpen(true);
        await navigate({ to: "/query/$id", params: { id: tabId } });
      }
      for (let attempt = 0; attempt < 30; attempt++) {
        const controller = editorAiController(tabId);
        if (controller) return controller;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return undefined;
    },
    openTab: openQueryTab,
    loadSource: async (object) => {
      const current = useConnectionsStore.getState();
      const connection = current.connections.find((entry) => entry.id === current.activeId);
      if (!connection) throw new Error("Keine Verbindung aktiv.");
      if (connection.kind !== "oracle")
        throw new Error(
          "object wird nur bei Oracle unterstützt. Quelltext per Abfrage lesen und mit sql öffnen.",
        );
      const database =
        useDbSelectionStore.getState().databaseByConnection[connection.id] ??
        databaseFromConnectionString(connection.connectionString) ??
        undefined;
      const load = (schema: string, name: string) =>
        getFunctionDefinition(
          connection.kind,
          effectiveConnectionString(connection),
          [schema, name, object.type].join("\u001f"),
          database,
        );
      try {
        return await load(object.schema, object.name);
      } catch (reason) {
        const schema = object.schema.toUpperCase();
        const name = object.name.toUpperCase();
        if (schema === object.schema && name === object.name) throw reason;
        return load(schema, name);
      }
    },
  });
  const withContext = async (items: ChatContextItem[]) => {
    if (!items.length) return {};
    const current = useConnectionsStore.getState();
    const connection = current.connections.find((entry) => entry.id === current.activeId) ?? null;
    const selection = useDbSelectionStore.getState();
    const context = await resolveChatContext(items, {
      queryClient,
      connection,
      database: connection
        ? (selection.databaseByConnection[connection.id] ??
          databaseFromConnectionString(connection.connectionString))
        : null,
      defaultSchema: connection ? (selection.schemaByConnection[connection.id] ?? null) : null,
      tabSql: currentTabSql(),
      tabTitle: currentQueryTab()?.title,
      tabSelection: (() => {
        const tab = currentQueryTab();
        return tab ? (editorAiController(tab.id)?.selectionLabel() ?? null) : null;
      })(),
      recentContext: thread.slice(-4).flatMap((message) => message.context ?? []),
      history: useQueryHistoryStore.getState().entries,
      shareValues: useEditorAiSettings.getState().shareValues,
    }).catch(() => "");
    return context ? { context, contextLabels: items.map((item) => `@${item.label}`) } : {};
  };
  const send = (
    text = prompt,
    files = attachments,
    items = contextItems,
    pictures = images,
    texts = documents,
    composer = true,
  ) => {
    if (!text.trim()) return;
    if (composer && (preparing || reading)) {
      toast.info(preparing ? "Bild wird noch vorbereitet" : "Dokument wird noch gelesen");
      return;
    }
    const clear = () => {
      if (!composer) return;
      setPrompt("");
      setAttachments([]);
      setImages([]);
      setDocuments([]);
      setContextItems([]);
    };
    if (run.current) {
      setQueue((entries) => [
        ...entries,
        {
          id: crypto.randomUUID(),
          text: text.trim(),
          attachments: files,
          images: pictures,
          documents: texts,
          context: items,
        },
      ]);
      clear();
      return;
    }
    const trimmed = text.trim();
    if (editorTab && !items.some((item) => item.kind === "tab")) items = [...items, editorTab];
    void withContext(items).then((extra) =>
      runTurn(
        thread,
        {
          id: crypto.randomUUID(),
          parentId: thread.at(-1)?.id ?? null,
          role: "user",
          text: trimmed,
          createdAt: Date.now(),
          ...(files.length ? { attachments: files } : {}),
          ...(pictures.length ? { images: pictures } : {}),
          ...(texts.length ? { documents: texts } : {}),
          ...extra,
        },
        clear,
      ),
    );
  };
  const ask = (text: string) => send(text, [], [], [], [], false);
  useEffect(() => {
    if (runId || !queue.length) return;
    setQueue(queue.slice(1));
    send(
      queue[0].text,
      queue[0].attachments,
      queue[0].context,
      queue[0].images,
      queue[0].documents,
      false,
    );
  });
  const pending = state.pendingPrompt;
  useEffect(() => {
    if (!pending || loading || runId || !(state.open || fullPage)) return;
    const context = state.pendingContext;
    useAiStore.setState({ pendingPrompt: "", pendingContext: [] });
    setView("chat");
    if (setupNeeded) {
      setPrompt(pending);
      setContextItems(context);
    } else send(pending, [], context, [], [], false);
  });
  const attached = state.pendingContext;
  useEffect(() => {
    if (!attached.length || state.pendingPrompt || !(state.open || fullPage)) return;
    useAiStore.setState({ pendingContext: [] });
    setView("chat");
    setContextItems((items) => [
      ...items.filter((item) => !attached.some((entry) => entry.id === item.id)),
      ...attached,
    ]);
    requestAnimationFrame(() => input.current?.focus());
  }, [attached, state.pendingPrompt, state.open, fullPage]);
  const draft = state.pendingDraft;
  useEffect(() => {
    if (!draft || !(state.open || fullPage)) return;
    useAiStore.setState({ pendingDraft: "" });
    setView("chat");
    setPrompt((current) => (current.trim() ? `${current}\n\n${draft}` : draft));
    requestAnimationFrame(() => {
      const element = input.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    });
  }, [draft, state.open, fullPage]);
  const edit = (message: AiMessage, text: string) => {
    const index = thread.indexOf(message);
    if (index < 0 || !text.trim()) return;
    void runTurn(thread.slice(0, index), {
      id: crypto.randomUUID(),
      parentId: thread[index - 1]?.id ?? null,
      role: "user",
      text: text.trim(),
      createdAt: Date.now(),
      ...(message.attachments ? { attachments: message.attachments } : {}),
      ...(message.images ? { images: message.images } : {}),
      ...(message.documents ? { documents: message.documents } : {}),
      ...(message.context
        ? { context: message.context, contextLabels: message.contextLabels }
        : {}),
    });
  };
  const retry = (message: AiMessage) => {
    const index = thread.indexOf(message);
    if (index > 0) void runTurn(thread.slice(0, index));
  };
  const switchBranch = (id: string | undefined) => {
    if (!session || run.current) return;
    actions.saveSession({ ...session, leafId: aiLatestLeaf(session, id), updatedAt: Date.now() });
  };
  const newChat = () => {
    actions.selectSession(null);
    setEditorContext(true);
    setAllowWrites(false);
    setAllowDdl(false);
    setProductionGrant(null);
    setMentioned([]);
    setContextItems([]);
    setApprovals([]);
    setQueue([]);
    setUsage({});
    setAttachments([]);
    setImages([]);
    setDocuments([]);
    setView("chat");
    setPanelTab("chat");
    input.current?.focus();
  };
  const exportSession = (id: string) => {
    const entry = state.sessions.find((item) => item.id === id);
    if (!entry) return;
    const name = entry.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "gespraech";
    void save({ defaultPath: `${name}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] })
      .then(async (path) => {
        if (!path) return;
        await writeTextFile(path, aiThreadMarkdown(entry.title, aiThread(entry)));
        toast.success("Gespräch exportiert");
      })
      .catch((error) => toast.error(`Export fehlgeschlagen: ${String(error)}`));
  };
  const copySession = (id: string) => {
    const entry = state.sessions.find((item) => item.id === id);
    if (entry) void copyWithToast(aiThreadMarkdown(entry.title, aiThread(entry)), "Gespräch");
  };
  const cancel = () => {
    if (!runId) return;
    liveFrame.flush();
    stopping.current = true;
    appController.current?.abort();
    void aiCancel(runId).catch((error) => setError(String(error)));
  };
  const active = connections.find((entry) => entry.id === activeId);
  const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(prompt);
  const suggestions = mentionMatch
    ? connections.filter(
        (connection) =>
          connection.name.toLocaleLowerCase().includes(mentionMatch[1].toLocaleLowerCase()) &&
          connection.id !== activeId &&
          !mentioned.includes(connection.id),
      )
    : [];
  const mentionTables = (): TableInfo[] => {
    if (!mentionMatch || !active) return [];
    const database =
      useDbSelectionStore.getState().databaseByConnection[active.id] ??
      databaseFromConnectionString(active.connectionString);
    const objects = queryClient.getQueryData<{ tables?: TableInfo[]; views?: TableInfo[] }>([
      "all-objects",
      active.id,
      database,
    ]);
    return objects?.tables
      ? [...objects.tables, ...(objects.views ?? [])]
      : (queryClient.getQueryData<TableInfo[]>(["all-tables", active.id, database]) ?? []);
  };
  const contextMatches =
    mentionMatch && activeId
      ? contextSuggestions(mentionMatch[1], mentionTables(), contextItems, 6)
      : [];
  const mentionCount = suggestions.length + contextMatches.length;
  const replaceMention = (label: string) => {
    if (!mentionMatch) return;
    setPrompt(`${prompt.slice(0, prompt.length - mentionMatch[1].length - 1)}@${label} `);
    input.current?.focus();
  };
  const selectMention = (id: string) => {
    const connection = connections.find((entry) => entry.id === id);
    if (!connection || !mentionMatch) return;
    setMentioned((ids) => [...ids, id]);
    replaceMention(connection.name);
  };
  const selectContext = (item: ChatContextItem) => {
    setContextItems((items) => [...items, item]);
    replaceMention(item.label);
  };
  const pickSession = (id: string) => {
    if (runId) return;
    const entry = state.sessions.find((session) => session.id === id);
    if (!entry) return;
    resetContext();
    if (entry.profileId !== profile.id) actions.selectProfile(entry.profileId);
    actions.selectSession(entry.id);
    setCwd(entry.cwd);
    setPanelTab("chat");
    setMentioned(
      entry.connectionIds.filter(
        (id) => id !== activeId && connections.some((connection) => connection.id === id),
      ),
    );
    setView("chat");
  };
  const history = {
    label: "Gesprächsverlauf",
    items: sessions
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((entry) => {
        const live = runId && liveSession.current?.id === entry.id;
        const [icon, label, tone] = live
          ? approvals.length
            ? [CircleHelp, "Wartet auf Eingabe", "text-amber-500"]
            : [LoaderCircle, "Arbeitet", "animate-spin text-primary"]
          : entry.failed
            ? [CircleX, "Fehlgeschlagen", "text-destructive"]
            : [CircleCheck, "Fertig", "text-emerald-500"];
        return {
          id: entry.id,
          label: entry.title,
          icon: (
            <span title={label} className="grid shrink-0">
              {entry.icon && icon === CircleCheck ? (
                <AiChatIcon name={entry.icon} className="size-3.5 text-muted-foreground" />
              ) : (
                <MorphIcon icon={icon} className={`size-3.5 ${tone}`} />
              )}
            </span>
          ),
        };
      }),
    activeId: state.sessionId,
    busy: Boolean(runId),
    empty: (
      <p className="px-2 py-1 text-xs text-muted-foreground">Deine Gespräche erscheinen hier.</p>
    ),
    onPick: pickSession,
    onRename: (id: string, title: string) => {
      const entry = state.sessions.find((session) => session.id === id);
      if (entry && !runId)
        actions.saveSession({ ...entry, title: title.slice(0, 70), updatedAt: Date.now() });
    },
    menu: (item: { id: string; label: string }, rename: () => void) => (
      <>
        <DropdownMenuItem disabled={Boolean(runId)} onSelect={rename}>
          <Pencil />
          Umbenennen
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => exportSession(item.id)}>
          <Download />
          Als Markdown exportieren
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copySession(item.id)}>
          <Copy />
          Als Markdown kopieren
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={Boolean(runId)}
          aria-label={`${item.label} löschen`}
          onSelect={() => {
            const entry = state.sessions.find((session) => session.id === item.id);
            if (entry)
              actions.saveSession({
                ...entry,
                deleted: true,
                messages: [],
                usage: undefined,
                usageModel: undefined,
                usageRequestedModel: undefined,
                updatedAt: Date.now(),
              });
          }}
        >
          <Trash2 />
          Löschen
        </DropdownMenuItem>
      </>
    ),
  };
  const onboarding = (
    <AiOnboarding
      onDone={(id) => {
        resetContext();
        actions.selectProfile(id);
        setSetupNeeded(false);
        refresh();
      }}
      onSettings={() => {
        setSetupNeeded(false);
        setView("settings");
      }}
    />
  );
  const busy = Boolean(runId);
  const missingSetup = Boolean(
    status &&
      (provider.cli ? !status.installed : profile.provider !== "compatible" && !status.keyStored),
  );
  const policyLocked = useOrganizationStore(
    (state) => state.policy?.managed === true && state.policy.allowMcpWrites === false,
  );
  const locked = Boolean(
    policyLocked ||
      (active && (active.readOnly || isReadOnlyConnection(active) || isProductionLocked(active))),
  );
  const cap = accessCap(active);
  const level: AiAccessLevel = locked
    ? "locked"
    : allowDdl && cap === "ddl"
      ? "ddl"
      : allowWrites && cap !== "read"
        ? "write"
        : "read";
  const t3Available = Boolean(t3.status?.installed);
  const canHandoff = Boolean(t3.status?.running && thread.length > 0 && !busy);
  const handoff = async () => {
    try {
      if (profile.provider === "t3" && session?.nativeId) {
        await t3Open(session.nativeId);
        return;
      }
      const lines = thread
        .filter((message) => message.text.trim())
        .slice(-30)
        .map(
          (message) =>
            `${message.role === "user" ? "Nutzer" : "Assistent"}: ${message.text.trim()}`,
        );
      const conversation = Array.from(lines.join("\n\n")).slice(-150_000).join("");
      const text = [
        "Übergabe aus dem l8db-KI-Assistenten.",
        active ? `Aktive Verbindung in l8db: ${active.name} (${active.kind})` : "",
        conversation ? `Bisheriges Gespräch:\n\n${conversation}` : "",
        "Mach hier weiter.",
      ]
        .filter(Boolean)
        .join("\n\n");
      const id = await t3Handoff(cwd, text, session?.title || "Aus l8db");
      setT3Thread(id);
      setView("t3");
      await t3Open(id);
    } catch (reason) {
      setError(String(reason));
    }
  };
  const t3Button = t3Available ? (
    <span ref={t3Feature.ref} className="relative inline-flex">
      <IconButton
        size="icon"
        variant={view === "t3" ? "secondary" : "ghost"}
        aria-label="T3-Code-Threads"
        data-feature="ai.t3"
        disabled={busy}
        onClick={() => setView(view === "t3" ? "chat" : "t3")}
      >
        <T3Mark />
      </IconButton>
      {t3Feature.isNew && (
        <span className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary" />
      )}
    </span>
  ) : null;
  const settingsButton = (
    <IconButton
      size="icon"
      variant={view === "settings" ? "secondary" : "ghost"}
      aria-label="KI-Einstellungen"
      disabled={busy}
      onClick={() => setView(view === "settings" ? "chat" : "settings")}
    >
      <Settings2 className="size-4" />
    </IconButton>
  );
  const strip = (
    <AiAccessStrip
      level={level}
      production={Boolean(active && isProduction(active))}
      connectionLabel={`${active ? active.name : "Kontext"}${mentioned.length ? ` +${mentioned.length}` : ""}`}
      connections={
        <AiContext
          connections={connections}
          activeId={activeId}
          mentioned={mentioned}
          setMentioned={setMentioned}
          skills={skills}
          selectedSkills={selectedSkills}
          setSelectedSkills={setSelectedSkills}
          servers={state.servers}
          selectedServers={selectedServers}
          setSelectedServers={setSelectedServers}
          disabled={busy}
          part="connections"
        />
      }
      onLevel={(next) => {
        const rank = ["read", "write", "ddl"];
        if (active && next !== "read" && rank.indexOf(next) > rank.indexOf(cap)) {
          setProductionConfirm({
            id: active.id,
            name: active.name,
            level: next,
            sessionId: session?.id ?? null,
          });
          return;
        }
        setAllowWrites(next !== "read");
        setAllowDdl(next === "ddl");
        if (next === "read") setProductionGrant(null);
        else if (active && isProduction(active))
          setProductionGrant({ id: active.id, level: next, sessionId: session?.id ?? null });
      }}
      disabled={busy}
      approval={<AiApprovalPicker profile={profile} disabled={busy} />}
      trailing={
        <AiUsage
          data={runId ? usage : (session?.usage ?? usage)}
          profile={runId ? profile : { ...profile, model: session?.usageModel ?? profile.model }}
          metadata={{
            ...metadata,
            requestedModel: runId ? profile.model : (session?.usageRequestedModel ?? profile.model),
          }}
          messages={thread}
          prompt={prompt}
          summary={session?.summary}
          spend={session?.spend}
          spendSeen={session?.spendSeen}
          running={Boolean(runId)}
          onSettings={() => setView("settings")}
        />
      }
      className={minimized ? "hidden group-data-active/mini:flex" : undefined}
    />
  );
  const composer = (
    <div
      className={cn(
        "mx-auto w-full shrink-0 px-3 pt-2 pb-3",
        fullPage ? "max-w-[46rem]" : "",
        !thread.length && !minimized && tab === "chat" && "my-auto",
      )}
    >
      {!thread.length && !minimized && <AiEmptyHero connectionName={active?.name} />}
      {mentionCount > 0 && (
        <AiMentionList
          contexts={contextMatches}
          connections={suggestions}
          onContext={selectContext}
          onConnection={selectMention}
        />
      )}
      {(contextItems.length > 0 || editorTab) && (
        <div ref={contextFeature.ref} className="mb-2">
          <AiContextChips
            items={
              editorTab && !contextItems.some((item) => item.kind === "tab")
                ? [editorTab, ...contextItems]
                : contextItems
            }
            isNew={contextFeature.isNew}
            disabled={busy}
            onRemove={(id) => {
              if (id === "tab") setEditorContext(false);
              setContextItems((items) => items.filter((item) => item.id !== id));
            }}
          />
        </div>
      )}
      {mentioned.length > 0 && (
        <AiMentionChips
          connections={mentioned.map((id) => ({
            id,
            name: connections.find((connection) => connection.id === id)?.name ?? "Entfernt",
          }))}
          disabled={busy}
          onRemove={(id) => setMentioned((ids) => ids.filter((entry) => entry !== id))}
        />
      )}
      <AnimatePresence initial={false}>
        {images.length + preparing > 0 && (
          <motion.div key="presence" {...appear("rise")} className="mb-2">
            <AiImageChips
              images={images}
              preparing={preparing}
              onRemove={(id) => setImages((current) => current.filter((image) => image.id !== id))}
            />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {documents.length + reading > 0 && (
          <motion.div key="presence" {...appear("rise")} className="mb-2">
            <AiDocumentChips
              documents={documents}
              reading={reading}
              onRemove={(id) =>
                setDocuments((current) => current.filter((document) => document.id !== id))
              }
            />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {attachments.length > 0 && (
          <motion.div key="presence" {...appear("rise")} className="mb-2">
            <AiAttachmentChips
              files={attachments}
              onRemove={(path) =>
                setAttachments((files) => files.filter((file) => file.path !== path))
              }
            />
          </motion.div>
        )}
      </AnimatePresence>
      {queue.length > 0 && (
        <AiQueue
          entries={queue}
          onRemove={(id) => setQueue((entries) => entries.filter((item) => item.id !== id))}
        />
      )}
      <AiComposerFrame
        minimized={minimized}
        approvals={
          runId && approvals.length > 0
            ? approvals.map((event) => (
                <AiApproval
                  key={String(event.data.id)}
                  event={event}
                  runId={runId}
                  onResolved={resolve}
                  onError={setError}
                />
              ))
            : null
        }
      >
        {strip}
        {productionConfirm && (
          <AiProductionConfirmDialog
            name={productionConfirm.name}
            level={productionConfirm.level}
            onConfirm={() => {
              setAllowWrites(true);
              setAllowDdl(productionConfirm.level === "ddl");
              setProductionGrant({
                id: productionConfirm.id,
                level: productionConfirm.level,
                sessionId: productionConfirm.sessionId,
              });
              setProductionConfirm(null);
            }}
            onClose={() => setProductionConfirm(null)}
          />
        )}
        <PromptInput
          inputRef={input}
          aria-label="Nachricht an AI"
          minRows={minimized ? 1 : undefined}
          placeholder={
            runId && approvals.length
              ? "Beantworte die Freigabe, um fortzufahren"
              : "Frage zu deinen Daten …"
          }
          value={prompt}
          onValueChange={setPrompt}
          loading={busy}
          queueable
          onStop={cancel}
          disabled={loading || Boolean(runId && approvals.length) || missingSetup}
          onSubmit={(text) => send(text)}
          onPaste={(event) => {
            const pasted = clipboardImages(event.clipboardData);
            const texts = clipboardDocuments(event.clipboardData);
            if ((!pasted.length && !texts.length) || event.clipboardData.getData("text/plain"))
              return;
            event.preventDefault();
            if (pasted.length)
              void addImages(fitting(pasted).map((file) => aiImage(file, file.name)));
            if (texts.length) void addDocuments(fittingDocuments(texts).map(aiDocumentFromFile));
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && runId) {
              event.preventDefault();
              cancel();
            } else if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              mentionCount
            ) {
              event.preventDefault();
              if (contextMatches.length) selectContext(contextMatches[0]);
              else selectMention(suggestions[0].id);
            }
          }}
          leadingAction={
            <>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Anhänge, Wissen, Skills und MCP-Server"
                    className="relative size-8 shrink-0 rounded-full"
                  >
                    <Plus className="size-4" />
                    {plusNew && (
                      <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  side="top"
                  className="w-72 max-w-[calc(100vw-32px)] rounded-2xl p-0 shadow-lg"
                  aria-label="Skills und MCP-Server"
                >
                  <AiPlusActions
                    connectionName={active?.name}
                    disabled={busy}
                    onAttach={pickFiles}
                    onKnowledge={() => setKnowledgeOpen(true)}
                  />
                  <AiContext
                    connections={connections}
                    activeId={activeId}
                    mentioned={mentioned}
                    setMentioned={setMentioned}
                    skills={skills}
                    selectedSkills={selectedSkills}
                    setSelectedSkills={setSelectedSkills}
                    servers={state.servers}
                    selectedServers={selectedServers}
                    setSelectedServers={setSelectedServers}
                    disabled={busy}
                    part="tools"
                  />
                </PopoverContent>
              </Popover>
              <AnimatePresence initial={false}>
                {minimized && active && (
                  <motion.span
                    key="presence"
                    {...presence("rise")}
                    title={`Zugriff: ${level === "write" ? "Daten ändern" : level === "ddl" ? "Schema ändern" : level === "locked" ? "Schreibgeschützt" : "Nur lesen"}`}
                    className="flex max-w-32 shrink-0 items-center gap-1.5 pr-1 text-xs font-medium text-muted-foreground group-data-active/mini:hidden"
                  >
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        level === "write"
                          ? "bg-amber-500"
                          : level === "ddl"
                            ? "bg-red-500"
                            : "bg-emerald-500",
                      )}
                    />
                    <span className="truncate">{active.name}</span>
                  </motion.span>
                )}
              </AnimatePresence>
            </>
          }
          trailingAction={
            <>
              <AiFastToggle profile={profile} models={models} disabled={busy} />
              <AiReasoningPicker profile={profile} models={models} disabled={busy} />
              <AiProviderPicker
                profile={profile}
                models={models}
                disabled={busy}
                loading={loading}
                onSelect={(id) => {
                  resetContext();
                  actions.selectProfile(id);
                  setView("chat");
                }}
              />
            </>
          }
          className={cn(
            "rounded-none border-0 bg-transparent px-2 pt-2 pb-2 focus-within:border-0",
            minimized &&
              "group-not-data-active/mini:flex group-not-data-active/mini:items-center group-not-data-active/mini:gap-1 group-not-data-active/mini:[&>div:last-child]:contents group-not-data-active/mini:[&>div:last-child>div:last-child]:order-2 group-not-data-active/mini:[&>textarea]:order-1 group-not-data-active/mini:[&>textarea]:min-w-0 group-not-data-active/mini:[&>textarea]:flex-1 group-not-data-active/mini:[&>textarea]:pt-0 group-not-data-active/mini:rounded-full group-not-data-active/mini:border group-not-data-active/mini:bg-background/80 group-not-data-active/mini:shadow-lg group-not-data-active/mini:shadow-black/20 group-not-data-active/mini:backdrop-blur-md group-not-data-active/mini:[&>div:last-child>div:last-child>*:not(:last-child)]:hidden",
          )}
        />
      </AiComposerFrame>
      {!thread.length && !minimized && active && !runId && <AiSuggestions onAsk={ask} />}
      {!thread.length && !minimized && <AiIssueIntro />}
    </div>
  );
  const chat = setupNeeded ? (
    onboarding
  ) : (
    <>
      {missingSetup && (
        <AiBanner
          tone="setup"
          action={
            <Button size="xs" variant="secondary" onClick={() => setView("settings")}>
              Einrichten
            </Button>
          }
        >
          {provider.cli ? `${provider.name} ist nicht eingerichtet.` : "API-Schlüssel fehlt."}
        </AiBanner>
      )}
      {tab === "results" ? (
        <AiResultsShelf figures={figures} />
      ) : (
        thread.length > 0 && (
          <div
            className={
              minimized
                ? "hidden h-[min(26rem,calc(85vh-18rem))] min-h-0 flex-col group-data-active/mini:flex"
                : "contents"
            }
          >
            <AiTranscript
              messages={thread}
              session={session}
              runId={runId}
              runStatus={approvals.length ? "Wartet auf deine Freigabe" : runStatus}
              onEdit={edit}
              onRetry={retry}
              onBranch={switchBranch}
              onAsk={ask}
            />
          </div>
        )
      )}
      {composer}
    </>
  );
  const alertMini =
    minimized &&
    "group-not-data-active/mini:mx-4 group-not-data-active/mini:mt-2 group-not-data-active/mini:rounded-2xl group-not-data-active/mini:border group-not-data-active/mini:border-destructive/25 group-not-data-active/mini:bg-background/90 group-not-data-active/mini:shadow-lg group-not-data-active/mini:shadow-black/10 group-not-data-active/mini:backdrop-blur-md";
  const main = (
    <>
      <AnimatePresence initial={false}>
        {!fullPage && (
          <motion.div key="presence" {...appear("rise")}>
            <AiPanelHeader
              title={session?.title || "KI-Assistent"}
              icon={session?.icon}
              titleNew={titleFeature.isNew}
              titleRef={titleFeature.ref}
              view={view}
              minimized={minimized}
              busy={busy}
              minimizeNew={minimizeFeature.isNew}
              minimizeRef={minimizeFeature.ref}
              onBack={() => setView("chat")}
              onNew={newChat}
              onHistory={() => setView("history")}
              onSettings={() => setView("settings")}
              t3={t3Button}
              onHandoff={canHandoff ? () => void handoff() : undefined}
              handoffNew={handoffFeature.isNew}
              handoffRef={handoffFeature.ref}
              onFullPage={() => void navigate({ to: "/ai" })}
              onMinimize={() => actions.setMinimized(true)}
              onRestore={() => actions.setMinimized(false)}
              onClose={() => {
                actions.setOpen(false);
                document.getElementById("ai-workspace-trigger")?.focus();
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>
      {!fullPage && !minimized && view === "chat" && figures.length > 0 && (
        <AiPanelTabs tab={tab} count={figures.length} onTab={setPanelTab} />
      )}
      <AnimatePresence initial={false}>
        {fullPage && view === "chat" && thread.length > 0 && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="flex h-12 shrink-0 items-center px-5"
          >
            <h2 className="flex min-w-0 items-center gap-2 text-[13px] font-semibold">
              {session?.icon && (
                <span ref={titleFeature.ref} className="grid shrink-0">
                  <AiChatIcon name={session.icon} className="size-3.5 text-muted-foreground" />
                </span>
              )}
              <span className="truncate">{session?.title}</span>
              {titleFeature.isNew && <NewBadge />}
            </h2>
          </motion.div>
        )}
      </AnimatePresence>
      {view === "settings" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <AiSettings
            key={profile.id}
            profile={profile}
            cwd={cwd}
            setCwd={setCwd}
            refresh={refresh}
            onError={setError}
          />
          <div className="px-4 pb-4">
            <AiCapabilities metadata={metadata} />
          </div>
        </div>
      ) : view === "t3" ? (
        <T3View threadId={t3Thread} onThread={setT3Thread} />
      ) : view === "history" ? (
        <div ref={historyFeature.ref} className="min-h-0 flex-1 px-1 pb-1">
          <SidebarNav {...history} />
        </div>
      ) : (
        chat
      )}
      {state.persistenceError && (
        <AiBanner tone="error" className={alertMini}>
          {state.persistenceError}
        </AiBanner>
      )}
      {error && (
        <AiBanner tone="error" className={alertMini} onClose={() => setError("")}>
          {error}
        </AiBanner>
      )}
    </>
  );
  return (
    <ChatApp
      open={false}
      keyboardShortcut={false}
      className="flex h-full min-h-0 flex-1 rounded-none border-0 group-not-data-active/mini:bg-transparent"
    >
      <AiFigureContext value={figureScope}>
        <aside
          ref={setAside}
          aria-label="AI-Arbeitsbereich"
          className={`flex h-full min-h-0 w-full bg-background group-not-data-active/mini:bg-transparent ${fullPage ? "flex-row" : "flex-col"}`}
        >
          {fullPage && setupNeeded && view === "chat" ? (
            onboarding
          ) : fullPage ? (
            <>
              <div ref={historyFeature.ref} className="flex bg-sidebar/50">
                <SidebarNav
                  {...history}
                  title="Gespräche"
                  collapsible
                  onNew={newChat}
                  headerActions={
                    <>
                      {t3Button}
                      {settingsButton}
                    </>
                  }
                />
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">{main}</div>
              <AnimatePresence initial={false}>
                {shelf && view === "chat" && (
                  <motion.div
                    key="presence"
                    {...presence("rise")}
                    className="flex w-[25rem] shrink-0 flex-col bg-muted/30"
                  >
                    <div className="flex h-12 shrink-0 items-center gap-2 px-4">
                      <h2 className="text-[13px] font-semibold">Ergebnisse</h2>
                      <AnimatePresence initial={false}>
                        {figures.length > 0 && (
                          <motion.span
                            key="presence"
                            {...presence("fade")}
                            className="rounded-md bg-primary/10 px-1.5 text-[11px] font-semibold tabular-nums text-primary"
                          >
                            {figures.length}
                          </motion.span>
                        )}
                      </AnimatePresence>
                    </div>
                    <AiResultsShelf figures={figures} />
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          ) : (
            main
          )}
        </aside>
      </AiFigureContext>
      {active && (
        <AiKnowledgeDialog
          connectionId={active.id}
          connectionName={active.name}
          open={knowledgeOpen}
          onOpenChange={setKnowledgeOpen}
          onGenerate={runId || setupNeeded ? undefined : () => ask(AI_KNOWLEDGE_PROMPT)}
          onDiscoverRules={runId || setupNeeded ? undefined : () => ask(AI_RULES_PROMPT)}
        />
      )}
    </ChatApp>
  );
}
