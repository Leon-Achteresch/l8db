import type { TourChapter, TourTrack } from "@/lib/tour/types";
import { TOUR_CHAPTERS } from "./data";
import { MCP_CHAPTERS } from "./mcp";

export { flattenTour, tourProgress } from "./progress";
export { MCP_CHAPTERS, TOUR_CHAPTERS };

export function tourChapters(track: TourTrack): TourChapter[] {
  return track === "mcp" ? MCP_CHAPTERS : TOUR_CHAPTERS;
}
