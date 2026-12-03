import { LoaderCircle, X } from "lucide-react";
import type { AiImage } from "@/lib/db/ai";
import { AiImageThumb } from "./ai-image-thumb";

export function AiImageChips({
  images,
  preparing = 0,
  onRemove,
}: {
  images: AiImage[];
  preparing?: number;
  onRemove?: (id: string) => void;
}) {
  if (!images.length && !preparing) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Angehängte Bilder">
      {images.map((image) => (
        <li
          key={image.id}
          title={image.name}
          className="relative size-14 shrink-0 overflow-hidden rounded-xl bg-muted/70"
        >
          <AiImageThumb image={image} />
          {onRemove && (
            <button
              type="button"
              aria-label={`${image.name} entfernen`}
              onClick={() => onRemove(image.id)}
              className="absolute top-1 right-1 grid size-5 cursor-pointer place-items-center rounded-md bg-background/85 text-muted-foreground shadow-sm outline-none backdrop-blur-sm transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-95"
            >
              <X className="size-3" />
            </button>
          )}
        </li>
      ))}
      {preparing > 0 && (
        <li
          aria-label="Bild wird vorbereitet"
          className="grid size-14 shrink-0 place-items-center rounded-xl bg-muted/70 text-muted-foreground"
        >
          <LoaderCircle className="size-4 animate-spin" />
        </li>
      )}
    </ul>
  );
}
