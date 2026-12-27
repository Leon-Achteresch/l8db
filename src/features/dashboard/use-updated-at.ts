import { useIsFetching } from "@tanstack/react-query";
import { useEffect, useState } from "react";

const TIME = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });

export function useUpdatedAt() {
  const fetching = useIsFetching({ queryKey: ["dashboard-data"] }) > 0;
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  useEffect(() => {
    if (!fetching) setUpdatedAt(TIME.format(Date.now()));
  }, [fetching]);
  return { fetching, updatedAt };
}
