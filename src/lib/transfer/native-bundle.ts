import type { CatalogObject, DatabaseKind } from "@/lib/db";
import { compareTypesFor, defaultCompareTypes } from "@/lib/schema-compare/types";
import { nativeScript, objectKey, pickableObjects, selectTables } from "./native-script";

declare const __SOURCES__: string;

interface StructureInput {
  kind: DatabaseKind;
  sourceSchema: string;
  targetSchema: string;
  objects: CatalogObject[];
  tables?: string[] | null;
  picked?: string[] | null;
}

function nativeTypes(kind: DatabaseKind): string {
  return JSON.stringify(kind === "oracle" ? compareTypesFor(kind) : defaultCompareTypes(kind));
}

function nativeStructure(input: string): string {
  const { kind, sourceSchema, targetSchema, objects, tables, picked }: StructureInput =
    JSON.parse(input);
  const chosen = tables ? new Set(tables) : null;
  const named = new Set((picked ?? []).map((name) => name.toLowerCase()));
  const keys = chosen
    ? [
        ...new Set(
          pickableObjects(objects)
            .filter((object) =>
              object.object_type === "trigger" && object.parent
                ? chosen.has(object.parent) || named.has(object.parent.toLowerCase())
                : named.has(object.name.toLowerCase()),
            )
            .map(objectKey),
        ),
      ]
    : undefined;
  const selection = selectTables(objects, tables ?? undefined, keys);
  const script = nativeScript(kind, sourceSchema, targetSchema, selection.objects);
  const found = new Set(selection.objects.map((object) => object.name.toLowerCase()));
  const missing = [...named].filter((name) => !found.has(name));
  return JSON.stringify({
    preData: script.preData,
    postData: script.postData,
    warnings: [
      ...selection.warnings,
      ...script.warnings,
      ...(missing.length > 0
        ? [`In ${sourceSchema} nicht gefunden und übersprungen: ${missing.join(", ")}`]
        : []),
    ],
  });
}

Object.assign(globalThis, { nativeSources: __SOURCES__, nativeTypes, nativeStructure });
