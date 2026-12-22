import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { SettingsDetails } from "@/features/settings/settings-details";
import { SettingsGroup } from "@/features/settings/settings-group";
import type { EditorAcceptSuggestionOnEnter, EditorTabCompletion } from "@/lib/settings";
import { ACCEPT_ON_ENTER_OPTIONS, TAB_COMPLETION_OPTIONS } from "./options";
import { PlsqlWarningRulesControls } from "./plsql-warning-rules";
import { Row } from "./row";
import { SliderValue } from "./slider-value";
import type { Store } from "./types";

export function EditorBehaviorSection({ store, compact }: { store: Store; compact: boolean }) {
  return (
    <SettingsGroup title="Vorschläge">
      <Row settingId="editor-quick-suggestions" compact={compact}>
        <Switch
          checked={store.editorQuickSuggestions}
          onCheckedChange={store.setEditorQuickSuggestions}
          aria-label="Vorschläge beim Tippen"
        />
      </Row>
      <Row settingId="editor-accept-suggestion-on-enter" compact={compact}>
        <Select
          value={store.editorAcceptSuggestionOnEnter}
          onValueChange={(value) =>
            store.setEditorAcceptSuggestionOnEnter(value as EditorAcceptSuggestionOnEnter)
          }
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-40 text-xs"
            aria-label="Enter übernimmt Vorschlag"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACCEPT_ON_ENTER_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row settingId="editor-tab-completion" compact={compact}>
        <Select
          value={store.editorTabCompletion}
          onValueChange={(value) => store.setEditorTabCompletion(value as EditorTabCompletion)}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-40 text-xs"
            aria-label="Tab übernimmt Vorschlag"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TAB_COMPLETION_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row
        settingId="editor-parameter-hints"
        featureId="settings.editor.parameter-hints"
        compact={compact}
      >
        <Switch
          checked={store.editorParameterHints}
          onCheckedChange={store.setEditorParameterHints}
          aria-label="Parameter-Hinweise"
        />
      </Row>
      <SettingsDetails>
        <Row settingId="editor-suggest-on-trigger-characters" compact={compact}>
          <Switch
            checked={store.editorSuggestOnTriggerCharacters}
            onCheckedChange={store.setEditorSuggestOnTriggerCharacters}
            aria-label="Trigger-Zeichen"
          />
        </Row>
        <Row settingId="suggest-delay" compact={compact}>
          <div className="flex w-40 items-center gap-2">
            <Slider
              min={0}
              max={500}
              step={10}
              value={[store.editorSuggestDelay]}
              onValueChange={([value]) => value !== undefined && store.setEditorSuggestDelay(value)}
              aria-label="Vorschlags-Verzögerung"
            />
            <SliderValue value={String(store.editorSuggestDelay)} unit="ms" />
          </div>
        </Row>
        <Row
          settingId="editor-plsql-warnings"
          featureId="settings.editor.plsql-warnings"
          compact={compact}
        >
          <Switch
            checked={store.oraclePlsqlWarnings}
            onCheckedChange={store.setOraclePlsqlWarnings}
            aria-label="PL/SQL-Warnungen"
          />
        </Row>
        {store.oraclePlsqlWarnings && <PlsqlWarningRulesControls store={store} compact={compact} />}
      </SettingsDetails>
    </SettingsGroup>
  );
}
