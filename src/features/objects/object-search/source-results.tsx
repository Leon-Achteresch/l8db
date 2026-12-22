import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { SourceMatch } from "@/lib/db";
import { useDebounced } from "@/lib/hooks/use-debounced";
import { useFunctionDefinitionQuery, useViewDefinitionQuery } from "@/lib/queries";
import {
  groupSourceHits,
  isViewSource,
  locateSourceLine,
  type SourceHit,
  sourceTarget,
} from "@/lib/source-search";
import { SourceGroup } from "./source-group";
import { SourcePreview } from "./source-preview";

const PAGE = 100;

interface SourceResultsProps {
  matches: SourceMatch[];
  limited: boolean;
  outdated: boolean;
  unreadable: number;
  pattern: RegExp;
  regex: RegExp | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}

export function SourceResults({
  matches,
  limited,
  outdated,
  unreadable,
  pattern,
  regex,
  inputRef,
  onClose,
}: SourceResultsProps) {
  const navigate = useNavigate();
  const list = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(PAGE);
  const [selectedId, setSelectedId] = useState<string>();
  const { groups, hits, total, objects } = useMemo(
    () => groupSourceHits(matches, regex, shown),
    [matches, regex, shown],
  );
  const selected = hits.find((hit) => hit.id === selectedId) ?? hits[0];
  const previewed = useDebounced(selected, 120);
  const view = previewed && isViewSource(previewed.match) ? previewed.match : undefined;
  const routine = useFunctionDefinitionQuery(previewed && !view ? previewed.match.oid : "");
  const viewText = useViewDefinitionQuery(view?.schema ?? "", view?.name ?? "", Boolean(view));
  const definition = view ? viewText : routine;
  const line = useMemo(
    () =>
      previewed
        ? definition.data === undefined
          ? previewed.line
          : locateSourceLine(definition.data, previewed)
        : 1,
    [definition.data, previewed],
  );

  const select = useCallback((hit: SourceHit) => setSelectedId(hit.id), []);
  const open = useCallback(
    (hit: SourceHit) => {
      onClose();
      void navigate(sourceTarget(hit.match, hit.id === previewed?.id ? line : hit.line));
    },
    [navigate, onClose, previewed, line],
  );

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !selected) return;
      if (event.key === "Enter") {
        event.preventDefault();
        if (!outdated) open(selected);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = hits[hits.indexOf(selected) + step];
      if (!next) return;
      setSelectedId(next.id);
      list.current?.querySelector(`[id="${CSS.escape(next.id)}"]`)?.scrollIntoView({
        block: "center",
      });
    };
    input.addEventListener("keydown", onKeyDown);
    return () => input.removeEventListener("keydown", onKeyDown);
  }, [inputRef, hits, selected, open, outdated]);

  return (
    <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex min-h-0 min-w-0 flex-col">
        <p role="status" className="px-2 pb-1 text-xs text-muted-foreground tabular-nums">
          {limited ? `Obergrenze erreicht: erste ${total} Treffer` : `${total} Treffer`} in{" "}
          {objects} {objects === 1 ? "Objekt" : "Objekten"}
          {unreadable ? ` · ${unreadable} verschlüsselt, nicht durchsuchbar` : ""}
        </p>
        <div
          ref={list}
          role="listbox"
          aria-label="Quelltexttreffer"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {groups.map((group) => (
            <SourceGroup
              key={group.key}
              group={group}
              selectedId={
                group.hits.some((hit) => hit.id === selected?.id) ? selected?.id : undefined
              }
              pattern={pattern}
              onSelect={select}
              onOpen={open}
            />
          ))}
          {hits.length < total ? (
            <Button
              variant="ghost"
              size="sm"
              className="my-2 w-full"
              onClick={() => setShown((count) => count + PAGE)}
            >
              Weitere {Math.min(PAGE, total - hits.length)} anzeigen
            </Button>
          ) : limited ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              Suchtext oder Schema eingrenzen, um mehr zu sehen.
            </p>
          ) : null}
        </div>
      </div>
      <SourcePreview
        hit={previewed}
        definition={definition.data}
        line={line}
        pattern={pattern}
        error={definition.error}
      />
    </div>
  );
}
