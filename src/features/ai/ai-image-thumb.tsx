import { ImageIcon } from "lucide-react";
import type { AiImage } from "@/lib/db/ai";

export function AiImageThumb({ image }: { image: AiImage }) {
  return image.thumb ? (
    <img src={image.thumb} alt={image.name} draggable={false} className="size-full object-cover" />
  ) : (
    <span
      role="img"
      aria-label={image.name}
      className="grid size-full place-items-center text-muted-foreground"
    >
      <ImageIcon className="size-4" />
    </span>
  );
}
