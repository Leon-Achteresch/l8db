import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { chatWireMessages } from "../src/lib/ai/chat-history";
import {
  AI_DOCUMENT_LIMIT,
  addAiDocuments,
  aiDocumentPath,
  clipboardDocuments,
} from "../src/lib/ai/documents";
import {
  AI_IMAGE_EDGE,
  AI_IMAGE_LIMIT,
  addAiImages,
  aiImagePath,
  clipboardImages,
  fitImage,
} from "../src/lib/ai/images";
import type { AiDocument, AiImage, AiMessage } from "../src/lib/db/ai";

const thumb = `data:image/jpeg;base64,${"A".repeat(4_000)}`;

const image = (index: number): AiImage => ({
  id: `${index.toString(16).padStart(32, "0")}.png`,
  name: `screenshot-${index}.png`,
  mime: "image/png",
  size: 3_000_000,
  thumb,
});

const document = (index: number): AiDocument => ({
  id: `${index.toString(16).padStart(32, "0")}.txt`,
  name: `Spezifikation ${index}.pdf`,
  format: "pdf",
  chars: 180_000,
  pages: 42,
  truncated: false,
});

const environment = () => ({
  os: platform(),
  release: release(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  ramBytes: totalmem(),
  bun: Bun.version,
});

test("image helpers fit, filter and bound attachments", () => {
  expect(fitImage(3200, 1800)).toEqual({ width: AI_IMAGE_EDGE, height: 1125 });
  expect(fitImage(1000, 8000)).toEqual({ width: 250, height: AI_IMAGE_EDGE });
  expect(fitImage(800, 600)).toEqual({ width: 800, height: 600 });
  expect(fitImage(0, 0)).toEqual({ width: 1, height: 1 });
  expect(["a.PNG", "b.jpeg", "c.webp", "d.csv", "e"].map(aiImagePath)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ]);
  const files = [
    new File(["x"], "shot.png", { type: "image/png" }),
    new File(["x"], "notes.txt", { type: "text/plain" }),
  ];
  expect(clipboardImages({ files } as unknown as DataTransfer).map((file) => file.name)).toEqual([
    "shot.png",
  ]);
  expect(clipboardImages(null)).toEqual([]);
  const first = addAiImages([image(1)], [image(1), image(2), image(2), image(3)]);
  expect(first.map((entry) => entry.id)).toEqual([image(1).id, image(2).id, image(3).id]);
  expect(
    addAiImages(
      first,
      Array.from({ length: 20 }, (_, index) => image(index + 10)),
    ),
  ).toHaveLength(AI_IMAGE_LIMIT);
});

test("document helpers route by extension and bound attachments", () => {
  expect(
    [
      "Spez.PDF",
      "C:\\Daten\\bericht.docx",
      "/tmp/folien.pptx",
      "pkg_kunde.pkb",
      "notiz.md",
      "tabelle.xlsx",
      "bild.png",
      "README",
      "ordner.pdf/datei",
    ].map(aiDocumentPath),
  ).toEqual([true, true, true, true, true, false, false, false, false]);
  const files = [
    new File(["x"], "shot.png", { type: "image/png" }),
    new File(["x"], "Vertrag.pdf", { type: "application/pdf" }),
    new File(["x"], "daten.xlsx"),
  ];
  expect(clipboardDocuments({ files } as unknown as DataTransfer).map((file) => file.name)).toEqual(
    ["Vertrag.pdf"],
  );
  expect(clipboardDocuments(null)).toEqual([]);
  const first = addAiDocuments([document(1)], [document(1), document(2), document(2)]);
  expect(first.map((entry) => entry.id)).toEqual([document(1).id, document(2).id]);
  expect(
    addAiDocuments(
      first,
      Array.from({ length: 20 }, (_, index) => document(index + 10)),
    ),
  ).toHaveLength(AI_DOCUMENT_LIMIT);
});

test("images and documents of a failed turn are not sent again", () => {
  const wire = chatWireMessages([
    { id: "u1", role: "user", text: "Bild?", images: [image(1)], documents: [document(1)] },
    { id: "a1", role: "assistant", text: "", error: "HTTP 400" },
    { id: "u2", role: "user", text: "Ohne Bild", images: [image(2)], documents: [document(2)] },
    { id: "a2", role: "assistant", text: "Ok" },
    { id: "u3", role: "user", text: "Weiter" },
  ]).messages;
  expect(wire.map((message) => message.images?.map((entry) => entry.id))).toEqual([
    undefined,
    undefined,
    [image(2).id],
    undefined,
    undefined,
  ]);
  expect(wire.map((message) => message.documents)).toEqual([
    undefined,
    undefined,
    [{ id: document(2).id, name: document(2).name }],
    undefined,
    undefined,
  ]);
});

test("image references keep chat wire and history small for long threads", async () => {
  const thread: AiMessage[] = Array.from({ length: 400 }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 ? "assistant" : "user",
    text: `Nachricht ${index}`,
    ...(index % 2
      ? {}
      : {
          images: Array.from({ length: AI_IMAGE_LIMIT }, (_, offset) => image(index * 10 + offset)),
          documents: Array.from({ length: AI_DOCUMENT_LIMIT }, (_, offset) =>
            document(index * 10 + offset),
          ),
        }),
  }));
  let wire = chatWireMessages(thread).messages;
  const building = await measureScenario(() => {
    wire = chatWireMessages(thread).messages;
  }, 30);
  const images = wire.flatMap((message) => message.images ?? []);
  const wireBytesPerImage = JSON.stringify(images).length / images.length;
  const historyBytesPerImage =
    JSON.stringify(thread.flatMap((message) => message.images ?? [])).length /
    (200 * AI_IMAGE_LIMIT);
  expect(wire.at(-2)?.images).toHaveLength(AI_IMAGE_LIMIT);
  expect(wire.filter((message) => message.role === "assistant" && message.images)).toEqual([]);
  expect(images[0]).toEqual({ id: image(0).id, name: image(0).name });
  expect(wireBytesPerImage).toBeLessThan(100);
  const documents = wire.flatMap((message) => message.documents ?? []);
  const wireBytesPerDocument = JSON.stringify(documents).length / documents.length;
  expect(documents).toHaveLength(200 * AI_DOCUMENT_LIMIT);
  expect(documents[0]).toEqual({ id: document(0).id, name: document(0).name });
  expect(wire.some((message) => message.text.includes("<document"))).toBe(false);
  expect(wireBytesPerDocument).toBeLessThan(100);
  expect(historyBytesPerImage).toBeLessThan(6_000);
  let addedDocuments: AiDocument[] = [];
  const documentCandidates = Array.from({ length: 10_000 }, (_, index) => document(index));
  const addingDocuments = await measureScenario(() => {
    addedDocuments = addAiDocuments([], documentCandidates);
  }, 30);
  expect(addedDocuments).toHaveLength(AI_DOCUMENT_LIMIT);
  let added: AiImage[] = [];
  const candidates = Array.from({ length: 10_000 }, (_, index) => image(index));
  const adding = await measureScenario(() => {
    added = addAiImages([], candidates);
  }, 30);
  expect(added).toHaveLength(AI_IMAGE_LIMIT);
  Bun.gc(true);
  const before = heapStats().heapSize;
  for (let index = 0; index < 5; index++) chatWireMessages(thread);
  Bun.gc(true);
  const retainedBytes = Math.max(0, heapStats().heapSize - before);
  await reportScenario("ai-image-references", {
    messages: thread.length,
    images: 200 * AI_IMAGE_LIMIT,
    documents: 200 * AI_DOCUMENT_LIMIT,
    building,
    adding,
    addingDocuments,
    wireBytesPerImage,
    wireBytesPerDocument,
    historyBytesPerImage,
    retainedBytes,
    dbRequests: 0,
    environment: environment(),
  });
  expect(building.medianMs).toBeLessThan(2);
  expect(building.p95Ms).toBeLessThan(5);
  expect(adding.medianMs).toBeLessThan(1);
  expect(adding.p95Ms).toBeLessThan(3);
  expect(addingDocuments.medianMs).toBeLessThan(1);
  expect(addingDocuments.p95Ms).toBeLessThan(3);
  expect(retainedBytes).toBeLessThan(2 * 1024 * 1024);
});
