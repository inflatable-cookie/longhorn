import { expect, test } from "bun:test";
import { archiveMarkerHits } from "./archive-marker-scan.ts";

test("scans archive bytes, including a positive control, rather than source text", () => {
  const markers = ["ControlHandler", "EvaluateRequest"];
  expect(archiveMarkerHits(Buffer.from("rlib:ControlHandler:EvaluateRequest"), markers)).toEqual(
    markers,
  );
  expect(archiveMarkerHits(Buffer.from("rlib:unrelated"), markers)).toEqual([]);
});
