import { useEffect, useState } from "react";
import { tourCovered, watchLayout } from "@/lib/tour/conditions";

export function useTourCovered(selector: string | null): boolean {
  const [covered, setCovered] = useState(false);

  useEffect(() => {
    const check = () => setCovered(tourCovered(selector));
    check();
    return watchLayout(check);
  }, [selector]);

  return covered;
}
