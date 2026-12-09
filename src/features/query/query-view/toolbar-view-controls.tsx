import { Maximize2, Minimize2 } from "lucide";
import { PanelBottomIcon, PanelLeftIcon } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { QueryEditorSettingsPopover } from "@/features/query/query-editor-settings-popover";
import { afterPaint } from "@/lib/after-paint";
import { useQueryWorkspace } from "@/lib/query-workspace";

interface ToolbarViewControlsProps {
  isSql: boolean;
  editorFocus: boolean;
  onEditorFocusChange: (focus: boolean) => void;
  resultFocus: boolean;
  onResultFocusChange: () => void;
  toolsMenu: ReactNode;
}

export function ToolbarViewControls({
  isSql,
  editorFocus,
  onEditorFocusChange,
  resultFocus,
  onResultFocusChange,
  toolsMenu,
}: ToolbarViewControlsProps) {
  const navigatorVisible = useQueryWorkspace((state) => state.navigatorVisible);
  return (
    <div className="flex shrink-0 items-center gap-1">
      {isSql && (
        <Button
          size="icon-sm"
          variant={navigatorVisible ? "secondary" : "ghost"}
          aria-label="Schema-Navigator umschalten"
          title="Schema und Statement-Navigator"
          aria-pressed={navigatorVisible}
          onClick={() =>
            afterPaint(() => {
              const workspace = useQueryWorkspace.getState();
              workspace.update({ navigatorVisible: !workspace.navigatorVisible });
            })
          }
        >
          <PanelLeftIcon className="size-3.5" />
        </Button>
      )}
      <Button
        size="icon-sm"
        variant={editorFocus ? "secondary" : "ghost"}
        title="Editor-Fokus umschalten"
        aria-label="Editor-Fokus umschalten"
        aria-pressed={editorFocus}
        onClick={() => onEditorFocusChange(!editorFocus)}
      >
        <MorphIcon icon={editorFocus ? Minimize2 : Maximize2} className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant={resultFocus ? "secondary" : "ghost"}
        title="Ergebnis vergrößern umschalten"
        aria-label="Ergebnis vergrößern umschalten"
        aria-pressed={resultFocus}
        onClick={onResultFocusChange}
      >
        <PanelBottomIcon className="size-3.5" />
      </Button>
      <QueryEditorSettingsPopover />
      {toolsMenu}
    </div>
  );
}
