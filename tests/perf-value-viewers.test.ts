import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHexLiteral,
  hexToBytes,
} from "../src/lib/value-viewers/binary";
import { analyzeValue } from "../src/lib/value-viewers/detect";
import {
  geometryBounds,
  parseGeometryValue,
  parseWkt,
  toWkt,
} from "../src/lib/value-viewers/geometry";
import { parseVectorValue } from "../src/lib/value-viewers/vector";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

const VERTICES = 100_000;
const MEBIBYTE = 1024 * 1024;

const points = Array.from({ length: VERTICES }, (_, i) => [
  Math.cos(i / 500) * 90,
  Math.sin(i / 700) * 45,
]);
const wkt = `LINESTRING(${points.map(([x, y]) => `${x} ${y}`).join(", ")})`;

function ewkbHex(): string {
  const bytes = new Uint8Array(13 + VERTICES * 16);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 1);
  view.setUint32(1, 0x20000002, true);
  view.setUint32(5, 4326, true);
  view.setUint32(9, VERTICES, true);
  points.forEach(([x, y], i) => {
    view.setFloat64(13 + i * 16, x, true);
    view.setFloat64(21 + i * 16, y, true);
  });
  return Buffer.from(bytes).toString("hex").toUpperCase();
}

test("geometry with 100,000 vertices parses, serializes and stays compact", async () => {
  const { geometry } = parseWkt(wkt);
  const parse = await measureScenario(() => {
    parseWkt(wkt);
  }, 15);
  const serialize = await measureScenario(() => {
    toWkt(geometry);
  }, 15);
  const bounds = await measureScenario(() => {
    geometryBounds([geometry]);
  }, 15);
  expect(toWkt(parseWkt(toWkt(geometry)).geometry)).toBe(toWkt(geometry));

  Bun.gc(true);
  const before = heapStats().heapSize;
  const held = Array.from({ length: 3 }, () => parseWkt(wkt));
  Bun.gc(true);
  const retainedBytes = Math.round((heapStats().heapSize - before) / held.length);
  reportScenario("value-viewer-geometry", {
    vertices: VERTICES,
    wktChars: wkt.length,
    parseMedianMs: parse.medianMs,
    parseP95Ms: parse.p95Ms,
    serializeMedianMs: serialize.medianMs,
    serializeP95Ms: serialize.p95Ms,
    boundsMedianMs: bounds.medianMs,
    retainedBytes,
  });
  expect(held).toHaveLength(3);
  expect(parse.medianMs).toBeLessThan(100);
  expect(parse.p95Ms).toBeLessThan(250);
  expect(serialize.medianMs).toBeLessThan(100);
  expect(serialize.p95Ms).toBeLessThan(250);
  expect(bounds.medianMs).toBeLessThan(20);
  expect(retainedBytes).toBeLessThan(8 * MEBIBYTE);
}, 30_000);

test("binary cells are decoded once and convert in linear time", async () => {
  const bytes = Uint8Array.from({ length: MEBIBYTE }, (_, i) => (i * 31 + (i >> 7)) & 255);
  const literal = `\\x${Buffer.from(bytes).toString("hex")}`;
  const base64 = Buffer.from(bytes).toString("base64");
  expect(hexToBytes(literal.slice(2))).toEqual(bytes);
  expect(bytesToHexLiteral(bytes)).toBe(literal);
  expect(bytesToBase64(bytes)).toBe(base64);
  expect(base64ToBytes(base64)).toEqual(bytes);

  const hexText = ewkbHex();
  expect(analyzeValue(hexText, "geometry").geometry).toEqual(parseGeometryValue(hexText));
  const analyzeBytes = await measureScenario(() => {
    analyzeValue(literal, "bytea");
  }, 15);
  const analyzeGeometry = await measureScenario(() => {
    analyzeValue(hexText, "geometry");
  }, 15);
  const convert = await measureScenario(() => {
    bytesToHexLiteral(bytes);
    bytesToBase64(bytes);
  }, 15);
  reportScenario("value-viewer-binary", {
    bytes: MEBIBYTE,
    ewkbVertices: VERTICES,
    analyzeMedianMs: analyzeBytes.medianMs,
    analyzeP95Ms: analyzeBytes.p95Ms,
    analyzeGeometryMedianMs: analyzeGeometry.medianMs,
    analyzeGeometryP95Ms: analyzeGeometry.p95Ms,
    convertMedianMs: convert.medianMs,
    convertP95Ms: convert.p95Ms,
  });
  expect(analyzeBytes.medianMs).toBeLessThan(40);
  expect(analyzeBytes.p95Ms).toBeLessThan(120);
  expect(analyzeGeometry.medianMs).toBeLessThan(60);
  expect(analyzeGeometry.p95Ms).toBeLessThan(180);
  expect(convert.medianMs).toBeLessThan(40);
  expect(convert.p95Ms).toBeLessThan(120);
});

test("a vector with 100,000 dimensions is read into one typed array", async () => {
  const values = Array.from({ length: 100_000 }, (_, i) => Math.sin(i));
  const text = JSON.stringify(values);
  expect(parseVectorValue(text, "vector")?.values).toEqual(new Float64Array(values));
  const timing = await measureScenario(() => {
    parseVectorValue(text, "vector");
  }, 15);
  reportScenario("value-viewer-vector", { dimensions: values.length, ...timing });
  expect(timing.medianMs).toBeLessThan(40);
  expect(timing.p95Ms).toBeLessThan(120);
});
