import { save } from "@tauri-apps/plugin-dialog";
import { writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { useReactFlow } from "@xyflow/react";
import { Copy, FileCode, FileText, Image } from "lucide-react";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { EXPORT_PADDING, EXPORT_SCALE } from "@/features/er-diagram/er-diagram-view/constants";
import {
  dataUrlToUint8Array,
  getDiagramBounds,
  getFlowElement,
} from "@/features/er-diagram/er-diagram-view/export-utils";
import type { ErNodeType } from "@/features/er-diagram/er-diagram-view/types";
import { copyPng } from "@/lib/chart-image";
import { onHotkeyAction } from "@/lib/hotkeys";
import { showCopiedMessage } from "@/lib/workspace-status";

export function ExportButtons({
  nodes,
  exporting,
  setExporting,
  prepareExport,
}: {
  nodes: ErNodeType[];
  exporting: boolean;
  setExporting: (exporting: boolean) => void;
  prepareExport: () => Promise<void>;
}) {
  const { getNodes, getEdges, getNodesBounds } = useReactFlow<ErNodeType>();

  const renderPng = useCallback(async () => {
    await prepareExport();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const currentNodes = getNodes();
    if (currentNodes.length === 0) throw new Error("Das Diagramm ist leer");
    const bounds = getDiagramBounds(getNodesBounds(currentNodes), getEdges());
    const w = bounds.width + EXPORT_PADDING * 2;
    const h = bounds.height + EXPORT_PADDING * 2;
    const el = await getFlowElement();
    const { toPng } = await import("html-to-image");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const dataUrl = await toPng(el, {
      width: w * EXPORT_SCALE,
      height: h * EXPORT_SCALE,
      style: {
        width: `${w}px`,
        height: `${h}px`,
        transform: `translate(${EXPORT_PADDING - bounds.x}px, ${EXPORT_PADDING - bounds.y}px) scale(1)`,
      },
      pixelRatio: EXPORT_SCALE,
    });
    return new Blob([new Uint8Array(dataUrlToUint8Array(dataUrl))], { type: "image/png" });
  }, [getNodes, getEdges, getNodesBounds, prepareExport]);

  const copyImage = useCallback(() => {
    if (exporting) return;
    setExporting(true);
    void copyPng(renderPng())
      .then(() => showCopiedMessage("Diagramm als PNG kopiert."))
      .catch((error) => toast.error(`Kopieren fehlgeschlagen: ${String(error)}`))
      .finally(() => setExporting(false));
  }, [exporting, renderPng, setExporting]);

  const doExport = useCallback(
    async (format: "png" | "svg" | "pdf") => {
      if (exporting) return;
      setExporting(true);

      try {
        await prepareExport();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const currentNodes = getNodes();
        if (currentNodes.length === 0) return;

        const bounds = getDiagramBounds(getNodesBounds(currentNodes), getEdges());
        const w = bounds.width + EXPORT_PADDING * 2;
        const h = bounds.height + EXPORT_PADDING * 2;

        const viewport = { x: EXPORT_PADDING - bounds.x, y: EXPORT_PADDING - bounds.y, zoom: 1 };

        const el = await getFlowElement();

        const extensions: Record<string, string> = {
          png: "png",
          svg: "svg",
          pdf: "pdf",
        };

        const filePath = await save({
          title: `ER-Diagramm als ${format.toUpperCase()} speichern`,
          defaultPath: `er-diagramm.${extensions[format]}`,
          filters: [
            {
              name: format.toUpperCase(),
              extensions: [extensions[format]],
            },
          ],
        });
        if (!filePath) return;
        const { toPng, toSvg } = await import("html-to-image");
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

        if (format === "png") {
          const dataUrl = await toPng(el, {
            width: w * EXPORT_SCALE,
            height: h * EXPORT_SCALE,
            style: {
              width: `${w}px`,
              height: `${h}px`,
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
            },
            pixelRatio: EXPORT_SCALE,
          });
          await writeFile(filePath, dataUrlToUint8Array(dataUrl));
        }

        if (format === "svg") {
          const svgString = await toSvg(el, {
            width: w * EXPORT_SCALE,
            height: h * EXPORT_SCALE,
            style: {
              width: `${w}px`,
              height: `${h}px`,
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
            },
          });
          await writeTextFile(filePath, svgString);
        }

        if (format === "pdf") {
          const dataUrl = await toPng(el, {
            width: w * EXPORT_SCALE,
            height: h * EXPORT_SCALE,
            style: {
              width: `${w}px`,
              height: `${h}px`,
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
            },
            pixelRatio: EXPORT_SCALE,
          });

          const { jsPDF } = await import("jspdf");
          const orientation = w > h ? "landscape" : "portrait";
          const pdf = new jsPDF({
            orientation,
            unit: "px",
            format: [w, h],
          });
          pdf.addImage(dataUrl, "PNG", 0, 0, w, h);
          const pdfBytes = pdf.output("arraybuffer");
          await writeFile(filePath, new Uint8Array(pdfBytes));
        }
      } finally {
        setExporting(false);
      }
    },
    [exporting, getNodes, getEdges, getNodesBounds, setExporting, prepareExport],
  );

  useEffect(() => {
    const stop = (["png", "svg", "pdf"] as const).map((format) =>
      onHotkeyAction(`er.export.${format}`, () => {
        if (nodes.length === 0) return;
        void doExport(format).catch((error) =>
          toast.error(`Export fehlgeschlagen: ${String(error)}`),
        );
      }),
    );
    return () => {
      for (const dispose of stop) dispose();
    };
  }, [doExport, nodes.length]);

  return (
    <div className="rounded-md bg-card border border-border shadow-sm flex items-center">
      <button
        data-feature="er-diagram.export"
        type="button"
        onClick={() => doExport("png")}
        disabled={exporting || nodes.length === 0}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors disabled:opacity-40 disabled:pointer-events-none rounded-l-md"
        title="Als PNG exportieren"
      >
        <Image className="size-3.5" />
        PNG
      </button>
      <div className="w-px h-5 bg-border" />
      <button
        type="button"
        onClick={() => doExport("svg")}
        disabled={exporting || nodes.length === 0}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors disabled:opacity-40 disabled:pointer-events-none"
        title="Als SVG exportieren"
      >
        <FileCode className="size-3.5" />
        SVG
      </button>
      <div className="w-px h-5 bg-border" />
      <button
        type="button"
        onClick={() => doExport("pdf")}
        disabled={exporting || nodes.length === 0}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors disabled:opacity-40 disabled:pointer-events-none"
        title="Als PDF exportieren"
      >
        <FileText className="size-3.5" />
        PDF
      </button>
      <div className="w-px h-5 bg-border" />
      <button
        type="button"
        onClick={copyImage}
        disabled={exporting || nodes.length === 0}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors disabled:opacity-40 disabled:pointer-events-none rounded-r-md"
        title="Als PNG kopieren"
        aria-label="Als PNG kopieren"
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  );
}
