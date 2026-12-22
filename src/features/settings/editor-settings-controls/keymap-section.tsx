import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingsGroup } from "@/features/settings/settings-group";
import type { EditorKeymap } from "@/lib/settings";
import { Row } from "./row";
import { EditorStatementSection } from "./statement-section";
import type { Store } from "./types";

const KEYMAP_OPTIONS: { value: EditorKeymap; label: string }[] = [
  { value: "default", label: "Standard" },
  { value: "vim", label: "Vim" },
];

export function EditorKeymapSection({ store, compact }: { store: Store; compact: boolean }) {
  return (
    <SettingsGroup title="Bedienung">
      <Row settingId="editor-keymap" compact={compact}>
        <Select
          value={store.editorKeymap}
          onValueChange={(value) => store.setEditorKeymap(value as EditorKeymap)}
        >
          <SelectTrigger size="sm" className="h-8 w-40 text-xs" aria-label="Vim-Modus">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KEYMAP_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <EditorStatementSection store={store} compact={compact} />
    </SettingsGroup>
  );
}
