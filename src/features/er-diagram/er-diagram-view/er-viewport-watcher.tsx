import { type NodesStore, useNodesStore, useViewportStore } from "@xyflow/react";
import { useEffect, useMemo } from "react";
import { visibleClusterIds } from "@/features/er-diagram/er-diagram-view/cluster-visibility";

const selectNodes = (state: NodesStore) => state.nodes;

export function ErViewportWatcher({ onChange }: { onChange: (ids: string[]) => void }) {
  const nodes = useNodesStore(selectNodes);
  const frames = useMemo(
    () =>
      nodes.flatMap((node) =>
        node.type === "clusterNode"
          ? [
              {
                id: node.id,
                position: node.position,
                width: node.width ?? 0,
                height: node.height ?? 0,
              },
            ]
          : [],
      ),
    [nodes],
  );
  const visibility = useViewportStore(({ transform: [x, y, zoom], width, height }) =>
    JSON.stringify(visibleClusterIds(frames, { x, y, zoom }, width, height)),
  );
  useEffect(() => {
    onChange(JSON.parse(visibility) as string[]);
  }, [visibility, onChange]);
  return null;
}
