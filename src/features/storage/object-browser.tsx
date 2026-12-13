import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TableDataError } from "@/features/table/table-data-error";
import { s3CreateFolder, s3RenameObject } from "@/lib/db";
import { errorMessageOf } from "@/lib/error-details";
import { useTableScrollState } from "@/lib/hooks/use-table-scroll-state";
import { appear } from "@/lib/motion-presets";
import { IS_MAC } from "@/lib/platform";
import { setBucketDropHandler } from "@/lib/storage/drop-target";
import { basename, parentPrefix } from "@/lib/storage/s3";
import { runStorageJob, withOverwritePrompt } from "@/lib/storage/transfers";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { CopyMoveDialog } from "./copy-move-dialog";
import { DeleteObjectsDialog } from "./delete-objects-dialog";
import { ObjectDetails } from "./object-details";
import { ObjectList } from "./object-list";
import { indexObjectRows } from "./object-row-index";
import { ObjectTextEditorDialog } from "./object-text-editor-dialog";
import { ObjectToolbar } from "./object-toolbar";
import { TextPromptDialog } from "./text-prompt-dialog";
import { TransferProgress } from "./transfer-progress";
import { UploadOptionsDialog } from "./upload-options-dialog";
import { useObjectActions } from "./use-object-actions";
import { type BrowserMode, type BrowserRow, useObjectListing } from "./use-object-listing";

const EMPTY_SELECTION = new Set<string>();

export function ObjectBrowser({
  bucket,
  scope,
  active,
}: {
  bucket: string;
  scope: string;
  active: boolean;
}) {
  const actions = useObjectActions(bucket);
  const [prefix, setPrefix] = useTabState(tabStateKey(scope, "prefix"), "");
  const [showVersions, setShowVersions] = useTabState(tabStateKey(scope, "showVersions"), false);
  const [filter, setFilter] = useTabState(tabStateKey(scope, "filter"), "");
  const [search, setSearch] = useTabState(tabStateKey(scope, "search"), "");
  const [selected, setSelected] = useTabState<Set<string>>(
    tabStateKey(scope, "selected"),
    EMPTY_SELECTION,
  );
  const [anchor, setAnchor] = useTabState<number | null>(tabStateKey(scope, "anchor"), null);
  const [detailsId, setDetailsId] = useTabState<string | null>(
    tabStateKey(scope, "detailsId"),
    null,
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameRow, setRenameRow] = useState<BrowserRow | null>(null);
  const [copyMove, setCopyMove] = useState<{ rows: BrowserRow[]; move: boolean } | null>(null);
  const [deleteRows, setDeleteRows] = useState<BrowserRow[] | null>(null);
  const [uploadOptions, setUploadOptions] = useState(false);
  const [editRow, setEditRow] = useState<BrowserRow | null>(null);

  const mode: BrowserMode = search ? "search" : showVersions ? "versions" : "objects";
  const listing = useObjectListing(bucket, prefix, mode, search);
  const allRows = useMemo(
    () => listing.data?.pages.flatMap((page) => page.rows) ?? [],
    [listing.data],
  );
  const needle = filter.trim().toLowerCase();
  const rows = useMemo(
    () =>
      needle && mode !== "search"
        ? allRows.filter((row) => row.name.toLowerCase().includes(needle))
        : allRows,
    [allRows, needle, mode],
  );
  const rowIndex = useMemo(() => indexObjectRows(rows), [rows]);
  const selectedRows = useMemo(() => rowIndex.selectedRows(selected), [rowIndex, selected]);
  const details = rowIndex.detail(detailsId);
  const folderCount = rowIndex.folderCount;
  const truncated = listing.data?.pages.at(-1)?.truncated ?? false;

  const seen = useRef({ scope, prefix, mode });
  useEffect(() => {
    const last = seen.current;
    seen.current = { scope, prefix, mode };
    if (last.scope !== scope || (last.prefix === prefix && last.mode === mode)) return;
    setSelected(new Set());
    setAnchor(null);
    setDetailsId(null);
  }, [scope, prefix, mode, setSelected, setAnchor, setDetailsId]);

  useTableScrollState(scrollRef, scope, "objects");

  useEffect(() => {
    if (!active || actions.readOnly) return;
    return setBucketDropHandler((paths) => void actions.upload(prefix, paths));
  }, [active, prefix, actions.readOnly, actions.upload]);

  function navigateTo(next: string) {
    setSearch("");
    setFilter("");
    setPrefix(next);
  }

  function select(
    row: BrowserRow,
    index: number,
    event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
  ) {
    if (event.shiftKey && anchor !== null) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      setSelected(new Set(rows.slice(from, to + 1).map((r) => r.id)));
    } else if (event.metaKey || event.ctrlKey) {
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(row.id)) next.delete(row.id);
        else next.add(row.id);
        return next;
      });
      setAnchor(index);
    } else {
      setSelected(new Set([row.id]));
      setAnchor(index);
    }
    setDetailsId(row.kind === "object" ? row.id : null);
  }

  function activate(row: BrowserRow) {
    if (row.kind === "folder") navigateTo(row.key);
    else setDetailsId(row.id);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (deleteRows !== null) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      return;
    if (
      event.key === "Backspace" &&
      (IS_MAC ? event.metaKey : event.ctrlKey) &&
      selectedRows.length &&
      !actions.readOnly
    ) {
      event.preventDefault();
      setDeleteRows(selectedRows);
    } else if (event.key === "Backspace" && !event.metaKey && !event.ctrlKey && prefix && !search) {
      event.preventDefault();
      navigateTo(parentPrefix(prefix));
    } else if (event.key === "a" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      setSelected(new Set(rows.map((row) => row.id)));
    }
  }

  const rowActions = {
    open: activate,
    download: (targets: BrowserRow[]) => void actions.download(targets),
    rename: setRenameRow,
    copy: (targets: BrowserRow[]) => setCopyMove({ rows: targets, move: false }),
    move: (targets: BrowserRow[]) => setCopyMove({ rows: targets, move: true }),
    remove: setDeleteRows,
    edit: setEditRow,
    presign: (row: BrowserRow) => void actions.copyPresigned(row),
    openExternally: (row: BrowserRow) => void actions.openExternally(row),
  };

  return (
    <fieldset
      aria-label="Objektbrowser"
      className="flex h-full min-h-0 min-w-0"
      onKeyDown={onKeyDown}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <ObjectToolbar
          bucket={bucket}
          prefix={prefix}
          readOnly={actions.readOnly}
          filter={filter}
          search={search}
          showVersions={showVersions}
          selectedCount={selectedRows.length}
          fetching={listing.isFetching}
          onNavigate={navigateTo}
          onFilter={setFilter}
          onSearch={(value) => {
            setSearch(value);
            setFilter("");
          }}
          onShowVersions={setShowVersions}
          onRefresh={() => void listing.refetch()}
          onUploadFiles={() => void actions.pickAndUpload(prefix, false)}
          onUploadFolder={() => void actions.pickAndUpload(prefix, true)}
          onUploadOptions={() => setUploadOptions(true)}
          onNewFolder={() => setNewFolderOpen(true)}
          onDownload={() => void actions.download(selectedRows)}
          onCopy={() => setCopyMove({ rows: selectedRows, move: false })}
          onMove={() => setCopyMove({ rows: selectedRows, move: true })}
          onDelete={() => setDeleteRows(selectedRows)}
        />
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" tabIndex={-1}>
          {listing.isLoading ? (
            <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <Spinner /> Lade Objekte…
            </div>
          ) : listing.isError && !listing.isFetchNextPageError ? (
            <div className="p-4">
              <TableDataError
                title="Objekte konnten nicht geladen werden"
                error={listing.error instanceof Error ? listing.error.message : listing.error}
                onRetry={() => void listing.refetch()}
              />
            </div>
          ) : (
            <ObjectList
              bucket={bucket}
              rows={rows}
              mode={mode}
              selected={selected}
              readOnly={actions.readOnly}
              filtered={needle !== "" && mode !== "search"}
              scrollRef={scrollRef}
              onSelect={select}
              onToggle={(row) =>
                setSelected((current) => {
                  const next = new Set(current);
                  if (next.has(row.id)) next.delete(row.id);
                  else next.add(row.id);
                  return next;
                })
              }
              onToggleAll={(checked) =>
                setSelected(checked ? new Set(rows.map((row) => row.id)) : new Set())
              }
              selectedRows={selectedRows}
              actions={rowActions}
            />
          )}
        </div>
        <footer className="flex shrink-0 items-center gap-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
          <span>
            {folderCount ? `${folderCount} Ordner · ` : ""}
            {rows.length - folderCount} {rows.length - folderCount === 1 ? "Objekt" : "Objekte"}
            {selectedRows.length ? ` · ${selectedRows.length} ausgewählt` : ""}
            {mode === "search" && truncated ? " · Suche begrenzt" : ""}
            {mode !== "search" && truncated && !listing.hasNextPage
              ? " · Liste unvollständig: Der Anbieter liefert keine neue Seitenmarke."
              : ""}
            <AnimatePresence initial={false}>
              {listing.isFetchNextPageError && (
                <motion.span key="presence" {...appear("fade")} role="alert">
                  {" "}
                  · Nachladen fehlgeschlagen: {errorMessageOf(listing.error)}
                </motion.span>
              )}
            </AnimatePresence>
          </span>
          {listing.hasNextPage ? (
            <Button
              size="xs"
              variant="outline"
              disabled={listing.isFetchingNextPage}
              onClick={() => void listing.fetchNextPage({ cancelRefetch: false })}
            >
              {listing.isFetchingNextPage ? <Spinner className="size-3" /> : null}
              {listing.isFetchNextPageError ? "Erneut versuchen" : "Weitere laden"}
            </Button>
          ) : null}
          <AnimatePresence initial={false}>
            {!actions.readOnly && (
              <motion.span key="presence" {...appear("fade")} className="hidden lg:inline">
                Dateien hierher ziehen zum Hochladen
              </motion.span>
            )}
          </AnimatePresence>
          <TransferProgress bucket={bucket} />
        </footer>
      </div>
      {details ? (
        <ObjectDetails
          key={details.id}
          bucket={bucket}
          scope={scope}
          row={details}
          readOnly={actions.readOnly}
          onClose={() => setDetailsId(null)}
          onEdit={() => setEditRow(details)}
          onDownload={() => void actions.download([details])}
        />
      ) : null}
      <TextPromptDialog
        open={newFolderOpen}
        title="Neuer Ordner"
        description={`Wird unter ${prefix || "der obersten Ebene"} angelegt.`}
        label="Ordnername"
        placeholder="berichte/2026"
        confirmLabel="Anlegen"
        onOpenChange={setNewFolderOpen}
        onSubmit={async (name) => {
          await s3CreateFolder(actions.url, bucket, `${prefix}${name.trim().replace(/^\/+/, "")}`);
          await actions.refresh();
          toast.success("Ordner angelegt");
        }}
      />
      <TextPromptDialog
        open={renameRow !== null}
        title={renameRow?.kind === "folder" ? "Ordner umbenennen" : "Objekt umbenennen"}
        description="Kopiert auf dem Server und löscht danach die Originale. Ordner mit Inhalt."
        label="Neuer Pfad"
        initial={renameRow?.key ?? ""}
        confirmLabel="Umbenennen"
        onOpenChange={(open) => !open && setRenameRow(null)}
        onSubmit={async (value) => {
          if (!renameRow) return;
          const outcome = await runStorageJob(
            actions.connection,
            bucket,
            `Umbenennen · ${basename(renameRow.key)}`,
            (jobId) =>
              withOverwritePrompt((overwrite) =>
                s3RenameObject(actions.url, bucket, renameRow.key, value.trim(), {
                  overwrite,
                  jobId,
                }),
              ),
          );
          await actions.refresh();
          if (outcome.errors.length) throw new Error(outcome.errors.join("\n"));
          toast.success(`${basename(renameRow.key)} umbenannt`);
        }}
      />
      <CopyMoveDialog
        bucket={bucket}
        prefix={prefix}
        request={copyMove}
        onClose={() => setCopyMove(null)}
      />
      {deleteRows && (
        <DeleteObjectsDialog
          bucket={bucket}
          rows={deleteRows}
          versionsMode={mode === "versions"}
          onClose={() => setDeleteRows(null)}
          onDeleted={() => {
            setSelected(new Set());
            setDetailsId(null);
          }}
        />
      )}
      <UploadOptionsDialog
        open={uploadOptions}
        prefix={prefix}
        onOpenChange={setUploadOptions}
        onUpload={(directory, properties) =>
          void actions.pickAndUpload(prefix, directory, properties)
        }
      />
      <ObjectTextEditorDialog bucket={bucket} row={editRow} onClose={() => setEditRow(null)} />
    </fieldset>
  );
}
