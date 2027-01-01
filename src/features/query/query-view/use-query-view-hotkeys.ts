import { useHotkeys } from "@tanstack/react-hotkeys";
import { type RefObject, useEffect } from "react";

import type { QueryEditorApi } from "@/features/query/query-editor-pane";
import { useActiveCapabilities } from "@/lib/db-selection";
import {
  commandById,
  formatHotkeyDisplay,
  isHotkeyAvailable,
  onHotkeyAction,
  resolveHotkey,
  useHotkeysStore,
} from "@/lib/hotkeys";

import { inFront, openModal } from "@/lib/open-layers";
import type { RunActions } from "./use-run-actions";

interface UseQueryViewHotkeysParams {
  actions: RunActions;
  connected: boolean;
  editorApiRef: RefObject<QueryEditorApi | null>;
  handleRunScript: () => void;
  handleExplain: () => void;
  handleFileSave: (saveAs: boolean) => Promise<void>;
  toggleHistory: () => void;
  openCsvExport: () => void;
}

const isInMonaco = (event: KeyboardEvent) => {
  const target = event.target as HTMLElement | null;
  return Boolean(target?.closest?.(".monaco-editor"));
};

export function useQueryViewHotkeys({
  actions,
  connected,
  editorApiRef,
  handleRunScript,
  handleExplain,
  handleFileSave,
  toggleHistory,
  openCsvExport,
}: UseQueryViewHotkeysParams) {
  const { handleRun, handleRunSelection, handleRunStatement, handleCheck, handlePreview } = actions;
  const capabilities = useActiveCapabilities();
  const hotkeyOverrides = useHotkeysStore((state) => state.overrides);
  const shortcutLabel = (id: string) => formatHotkeyDisplay(resolveHotkey(id, hotkeyOverrides));
  const hotkeyFor = (id: string, fallback: string) =>
    (hotkeyOverrides[id] ?? commandById(id)?.defaultHotkey ?? fallback) as never;

  useHotkeys(
    (
      [
        "query.run",
        "query.runSelection",
        "query.runStatement",
        "query.check",
        "query.preview",
      ] as const
    ).flatMap((id) => {
      const command = commandById(id);
      if (!command || !isHotkeyAvailable(id, { hasConnection: true, capabilities })) return [];
      const runAction =
        id === "query.run"
          ? handleRun
          : id === "query.runSelection"
            ? handleRunSelection
            : id === "query.runStatement"
              ? handleRunStatement
              : id === "query.preview"
                ? handlePreview
                : handleCheck;
      const primary = (hotkeyOverrides[id] ?? command.defaultHotkey) as never;
      const rows = [
        {
          hotkey: primary,
          callback: (event: KeyboardEvent) => {
            if (isInMonaco(event)) return;
            if (id === "query.check" || id === "query.preview") void runAction();
            else (runAction as () => void)();
          },
          options: { enabled: connected && inFront, ignoreInputs: false },
        },
      ];
      if (!hotkeyOverrides[id]) {
        for (const alias of command.aliases ?? []) {
          rows.push({
            hotkey: alias as never,
            callback: () => {
              if (id === "query.check" || id === "query.preview") void runAction();
              else (runAction as () => void)();
            },
            options: { enabled: connected && inFront, ignoreInputs: false },
          });
        }
      }
      return rows;
    }),
    { preventDefault: true, stopPropagation: true },
  );

  const editorCommand = (run: () => void) => (event: KeyboardEvent) => {
    if (isInMonaco(event)) return;
    run();
  };

  const canExplain = isHotkeyAvailable("query.explain", { hasConnection: connected, capabilities });
  useHotkeys(
    [
      {
        hotkey: hotkeyFor("query.runScript", "Mod+Alt+Shift+Enter"),
        callback: editorCommand(handleRunScript),
        options: { enabled: connected && inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.explain", "Mod+Shift+X"),
        callback: editorCommand(handleExplain),
        options: { enabled: canExplain && inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.describe", "F4"),
        callback: editorCommand(() =>
          editorApiRef.current?.action("editor.action.revealDefinition"),
        ),
        options: { enabled: connected && inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.save", "Mod+S"),
        callback: editorCommand(() => void handleFileSave(false)),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.saveAs", "Mod+Shift+S"),
        callback: () => void handleFileSave(true),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.format", "Shift+Alt+F"),
        callback: editorCommand(() => editorApiRef.current?.format()),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.comment", "Mod+/"),
        callback: editorCommand(() => editorApiRef.current?.toggleComment()),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.packageMembers", "Control+Shift+G"),
        callback: editorCommand(() => editorApiRef.current?.action("editor.action.quickOutline")),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.bookmark", "Mod+Alt+B"),
        callback: editorCommand(() => editorApiRef.current?.toggleBookmark()),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.nextBookmark", "F2"),
        callback: editorCommand(() => editorApiRef.current?.gotoBookmark("next")),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.prevBookmark", "Shift+F2"),
        callback: editorCommand(() => editorApiRef.current?.gotoBookmark("previous")),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: hotkeyFor("query.history", "Mod+H"),
        callback: editorCommand(toggleHistory),
        options: {
          enabled: () =>
            inFront() || openModal()?.getAttribute("data-slot") === "query-history-dialog",
          ignoreInputs: false,
        },
      },
      {
        hotkey: hotkeyFor("grid.export", "Mod+E"),
        callback: openCsvExport,
        options: { enabled: connected && inFront, ignoreInputs: false },
      },
    ],
    { preventDefault: true, stopPropagation: true },
  );

  useEffect(() => onHotkeyAction("query.run", handleRun), [handleRun]);
  useEffect(() => onHotkeyAction("query.runSelection", handleRunSelection), [handleRunSelection]);
  useEffect(() => onHotkeyAction("query.runStatement", handleRunStatement), [handleRunStatement]);
  useEffect(() => onHotkeyAction("query.check", () => void handleCheck()), [handleCheck]);
  useEffect(() => onHotkeyAction("query.preview", () => void handlePreview()), [handlePreview]);
  useEffect(() => onHotkeyAction("query.runScript", handleRunScript), [handleRunScript]);
  useEffect(() => onHotkeyAction("query.explain", handleExplain), [handleExplain]);
  useEffect(() => onHotkeyAction("query.save", () => void handleFileSave(false)), [handleFileSave]);
  useEffect(
    () => onHotkeyAction("query.saveAs", () => void handleFileSave(true)),
    [handleFileSave],
  );
  useEffect(() => onHotkeyAction("grid.export", openCsvExport), [openCsvExport]);
  useEffect(() => {
    const stop = [
      onHotkeyAction("query.format", () => editorApiRef.current?.format()),
      onHotkeyAction("query.comment", () => editorApiRef.current?.toggleComment()),
      onHotkeyAction("query.describe", () =>
        editorApiRef.current?.action("editor.action.revealDefinition"),
      ),
      onHotkeyAction("query.complete", () =>
        editorApiRef.current?.action("editor.action.triggerSuggest"),
      ),
      onHotkeyAction("query.packageMembers", () =>
        editorApiRef.current?.action("editor.action.quickOutline"),
      ),
      onHotkeyAction("query.bookmark", () => editorApiRef.current?.toggleBookmark()),
      onHotkeyAction("query.nextBookmark", () => editorApiRef.current?.gotoBookmark("next")),
      onHotkeyAction("query.prevBookmark", () => editorApiRef.current?.gotoBookmark("previous")),
      onHotkeyAction("query.history", toggleHistory),
    ];
    return () => {
      for (const dispose of stop) dispose();
    };
  }, [editorApiRef, toggleHistory]);

  return shortcutLabel;
}
