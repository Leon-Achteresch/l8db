import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { NewFeatureId } from "@/lib/new-features";
import type { PaletteHistory } from "@/lib/palette-history";

export type CommandItem = {
  id: string;
  label: string;
  group?: string;
  kind?: "command" | "setting" | "object" | "connection";
  context?: string;
  hint?: string;
  summary?: string;
  keywords?: string[];
  icon?: LucideIcon;
  logo?: ReactNode;
  badge?: ReactNode;
  featureId?: NewFeatureId;
  parentId?: string;
  videoId?: string;
  onSelect: () => void;
};

export interface CommandPaletteProps {
  items: CommandItem[];
  /** Opens with Cmd/Ctrl + this key. Default: "k" */
  shortcut?: string;
  placeholder?: string;
  emptyMessage?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  maxVisible?: number;
  lockDocumentScroll?: boolean;
  featureId?: NewFeatureId;
  queryItem?: (query: string) => CommandItem;
  queryItems?: (query: string, unusedOnly: boolean) => CommandItem[];
  initialQuery?: string;
  commandFeatureId?: NewFeatureId;
  history?: PaletteHistory;
  onSelectItem?: (item: CommandItem) => void;
  renderPreview?: (item: CommandItem) => ReactNode;
  onMissing?: (query: string) => void;
}
