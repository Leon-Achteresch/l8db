import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type AiModel, type AiProfile, aiModels } from "@/lib/db/ai";

const DEFAULT = "__default";

interface Props {
  profile: AiProfile | null;
  value: string;
  fallback: string;
  disabled: boolean;
  onChange: (model: string) => void;
}

export function ReportsModelSelect({ profile, value, fallback, disabled, onChange }: Props) {
  const [models, setModels] = useState<AiModel[]>([]);

  useEffect(() => {
    let live = true;
    setModels([]);
    if (!profile) return;
    aiModels(profile)
      .then((result) => {
        if (live) setModels(result.models.slice(0, 200));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [profile]);

  if (models.length === 0)
    return (
      <Input
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder={fallback}
        spellCheck={false}
        aria-label="Modell für Fehlerberichte"
        className="h-8 w-56 font-mono text-xs"
      />
    );

  const listed = value && !models.some((model) => model.id === value);
  return (
    <Select
      value={value || DEFAULT}
      disabled={disabled}
      onValueChange={(model) => onChange(model === DEFAULT ? "" : model)}
    >
      <SelectTrigger size="sm" className="h-8 w-56 text-xs" aria-label="Modell für Fehlerberichte">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT} className="text-xs">
          Automatisch ({fallback})
        </SelectItem>
        {listed ? (
          <SelectItem value={value} className="font-mono text-xs">
            {value}
          </SelectItem>
        ) : null}
        {models.map((model) => (
          <SelectItem key={model.id} value={model.id} className="text-xs">
            {model.name || model.id}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
