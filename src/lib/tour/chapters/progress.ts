import type { TourChapter } from "@/lib/tour/types";
import { TOUR_CHAPTERS } from "./data";

export function flattenTour(chapters: TourChapter[] = TOUR_CHAPTERS) {
  return chapters.flatMap((chapter, chapterIndex) =>
    chapter.steps.map((step, stepIndex) => ({ chapter, chapterIndex, step, stepIndex })),
  );
}

export function tourProgress(
  chapterIndex: number,
  stepIndex: number,
  chapters: TourChapter[] = TOUR_CHAPTERS,
) {
  const done = chapters
    .slice(0, chapterIndex)
    .reduce((sum, chapter) => sum + chapter.steps.length, 0);
  return {
    current: done + stepIndex + 1,
    total: flattenTour(chapters).length,
  };
}
