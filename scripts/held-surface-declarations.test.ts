import { expect, test } from "bun:test";
import {
  checkHeldCrates,
  checkHeldSelection,
  hasRetainedDeclaration,
} from "./held-surface-declarations.ts";

test("held selections come from every row and missing headings fail closed", () => {
  const rows = [
    ["", "age", "held-for-consumer", "need", "trigger", "`hidden-crate`"],
    ["", "bridge", "held-for-consumer", "need", "trigger", "`supervision`"],
  ] as Array<RegExpMatchArray>;
  const guide = "## Add One System At A Time\nvisible\n## Held Surface\n";
  expect(checkHeldSelection(guide, rows)).toEqual(["hidden-crate", "supervision"]);
  expect(() =>
    checkHeldSelection(guide.replace("Add One System At A Time", "Renamed"), rows),
  ).toThrow();
  expect(() => checkHeldSelection(guide.replace("visible", "supervision"), rows)).toThrow();
  expect(checkHeldSelection(guide.replace("visible", "supervisionship"), rows)).toEqual([
    "hidden-crate",
    "supervision",
  ]);
});

test("a comment or another type's member cannot preserve a retained item", () => {
  expect(
    hasRetainedDeclaration(
      "// pub enum DocumentFormat { Toml }\nstruct Other { retryable: bool }",
      "DocumentFormat::Toml",
    ),
  ).toBe(false);
  expect(
    hasRetainedDeclaration(
      "struct Other { retryable: bool } // TransferAbort.retryable",
      "TransferAbort.retryable",
    ),
  ).toBe(false);
  expect(hasRetainedDeclaration("#[cfg(test)] mod tests { pub struct Fake; }", "Fake")).toBe(false);
  expect(
    hasRetainedDeclaration("pub enum DocumentFormat { Other(Toml, u8) }", "DocumentFormat::Toml"),
  ).toBe(false);
  expect(
    hasRetainedDeclaration(
      "pub struct TransferAbort { other: Pair<retryable, u8> }",
      "TransferAbort.retryable",
    ),
  ).toBe(false);
  expect(
    hasRetainedDeclaration("pub enum DocumentFormat { Toml, Json }", "DocumentFormat::Toml"),
  ).toBe(true);
  expect(
    hasRetainedDeclaration(
      "pub struct TransferAbort { pub retryable: bool }",
      "TransferAbort.retryable",
    ),
  ).toBe(true);
});

test("enum payload mentions do not count as variants", () => {
  expect(
    hasRetainedDeclaration(
      "pub enum Outer { Inner(MilestoneRetention), Other { field: MilestoneRetention } }",
      "MilestoneRetention",
    ),
  ).toBe(false);
  expect(
    hasRetainedDeclaration(
      'pub enum Outer { #[cfg(feature = "x")] MilestoneRetention, Other(Vec<(u8, u8)>) }',
      "MilestoneRetention",
    ),
  ).toBe(true);
});

test("each held crate in the register must exist in the generated API", () => {
  const rows = [
    ["", "age (`longhorn-config-age`)"],
    ["", "bridge (`longhorn-bridge`)"],
  ] as Array<RegExpMatchArray>;
  const crates = new Map([
    ["longhorn-config-age", "crates/longhorn-config-age"],
    ["longhorn-bridge", "crates/longhorn-bridge"],
  ]);
  expect(checkHeldCrates(rows, crates)).toEqual(["longhorn-config-age", "longhorn-bridge"]);
  crates.delete("longhorn-bridge");
  expect(() => checkHeldCrates(rows, crates)).toThrow(/held crate missing.*longhorn-bridge/);
});
