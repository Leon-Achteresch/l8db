import { formatDuration } from "@/lib/automation/format";
import { useNow } from "@/lib/automation/use-now";

interface Props {
  startedAt: string;
}

export function RunElapsed({ startedAt }: Props) {
  const now = useNow(1000);
  return formatDuration(now - new Date(startedAt).getTime());
}
