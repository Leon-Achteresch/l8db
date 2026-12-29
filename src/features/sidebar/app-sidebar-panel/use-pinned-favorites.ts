import { useMemo } from "react";
import { useActiveConnection } from "@/lib/connections";
import { useActiveDatabase, useActiveSchema } from "@/lib/db-selection";
import { favoritesFor, pinFavorites, useObjectFavoritesStore } from "@/lib/object-favorites";
import { useAllSchemaObjectsQuery } from "@/lib/queries/schema-queries";

export function usePinnedFavorites(
  items: { schema: string; name: string }[] | undefined,
  type: "table" | "view",
) {
  const connectionId = useActiveConnection()?.id;
  const database = useActiveDatabase();
  const schema = useActiveSchema();
  const favorites = useObjectFavoritesStore((state) => state.favorites);
  const pins = useMemo(
    () => favoritesFor(favorites, connectionId, database).filter((pin) => pin.type === type),
    [favorites, connectionId, database, type],
  );
  const { data: objects } = useAllSchemaObjectsQuery(
    Boolean(items) && pins.some((pin) => pin.schema !== schema),
  );
  return useMemo(() => {
    if (!items) return undefined;
    const known = type === "table" ? objects?.tables : objects?.views;
    const visible = pins.filter(
      (pin) =>
        pin.schema !== schema &&
        (!known || known.some((item) => item.schema === pin.schema && item.name === pin.name)),
    );
    return pinFavorites(items, pins, visible);
  }, [items, pins, objects, schema, type]);
}
