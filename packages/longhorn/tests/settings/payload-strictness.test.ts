import { describe, expect, test } from "bun:test";

import {
  assertValidSettingsApplyCommand,
  assertValidSettingsLoadCommand,
  assertValidSettingsLoadOutcome,
  assertValidSettingsMutationResult,
  assertValidSettingsRegistrySnapshot,
  assertValidSettingsResetCommand,
  assertValidSettingsScopeSnapshot,
} from "../../src/settings/index.ts";
import { expectStrict } from "../corruption.ts";
import { fixture, registry, snapshot } from "./support.ts";

// The consumer owns what is inside an opaque envelope.
const options = { raw: (path: string) => /\.value$/.test(path) };

function withModule(id: string): () => void {
  return () => {
    const value = registry();
    value.modules[0]!.id = id;
    assertValidSettingsRegistrySnapshot(value);
  };
}

function withOrder(order: number): () => void {
  return () => {
    const value = registry();
    value.modules[0]!.order = order;
    assertValidSettingsRegistrySnapshot(value);
  };
}

function withCodec(codecVersion: number): () => void {
  return () => {
    const value = snapshot();
    value.values[0]!.effective.codecVersion = codecVersion;
    assertValidSettingsScopeSnapshot(value);
  };
}

/** A dense list that counts every item read. */
function guarded(length: number) {
  let count = 0;
  const items: Array<unknown> = Array.from({ length }, () => null);
  for (let index = 0; index < length; index += 1) {
    Object.defineProperty(items, index, {
      configurable: true,
      enumerable: true,
      get: () => {
        count += 1;
        throw new Error("item read");
      },
    });
  }
  return { items, reads: () => count };
}

describe("settings payload strictness", () => {
  test("refuses any corrupted member of the registry", () => {
    expectStrict(assertValidSettingsRegistrySnapshot, fixture.registry, options);
  });

  test("refuses any corrupted member of a scope payload or command", () => {
    const categories = [
      [assertValidSettingsScopeSnapshot, fixture.snapshots],
      [assertValidSettingsLoadCommand, fixture.loadCommands],
      [assertValidSettingsApplyCommand, fixture.applyCommands],
      [assertValidSettingsResetCommand, fixture.resetCommands],
      [assertValidSettingsLoadOutcome, fixture.loadOutcomes],
      [assertValidSettingsMutationResult, fixture.mutationResults],
    ] as const;
    for (const [validate, payloads] of categories) {
      for (const payload of payloads) {
        expectStrict(validate, payload, options);
      }
    }
  });

  test("refuses an unknown field on each module-owned definition", () => {
    for (const category of ["renderers", "scopes", "capabilities"] as const) {
      const value = registry();
      Object.assign(value[category][0]!, { extra: true });
      expect(() => assertValidSettingsRegistrySnapshot(value)).toThrow(
        "incompatible settings protocol: unknown_field",
      );
    }
  });

  test("holds orders and codec versions to their Rust widths", () => {
    expect(withOrder(-(2 ** 31))).not.toThrow();
    expect(withOrder(2 ** 31 - 1)).not.toThrow();
    for (const order of [2 ** 31, -(2 ** 31) - 1, 0.5]) {
      expect(withOrder(order)).toThrow("incompatible settings protocol: invalid_shape");
    }

    expect(withCodec(2 ** 32 - 1)).not.toThrow();
    expect(withCodec(2 ** 32)).toThrow("incompatible settings protocol: invalid_opaque_value");
  });

  test("refuses an oversized registry list before reading an item", () => {
    const lists = [
      ["modules", "maximumModules"],
      ["sections", "maximumSections"],
      ["pages", "maximumPages"],
      ["renderers", "maximumRenderers"],
      ["scopes", "maximumScopes"],
      ["applyUnits", "maximumApplyUnits"],
      ["capabilities", "maximumCapabilities"],
      ["composedCapabilities", "maximumCapabilities"],
    ] as const;
    for (const [list, limit] of lists) {
      const value = registry();
      const oversized = guarded(value.limits[limit] + 1);
      Object.assign(value, { [list]: oversized.items });
      expect(() => assertValidSettingsRegistrySnapshot(value)).toThrow(
        "incompatible settings protocol: invalid_registry",
      );
      expect([list, oversized.reads()]).toEqual([list, 0]);
    }
    for (const [list, limit] of [
      ["keywords", "maximumKeywordsPerPage"],
      ["anchors", "maximumAnchorsPerPage"],
    ] as const) {
      const value = registry();
      const oversized = guarded(value.limits[limit] + 1);
      Object.assign(value.pages[0]!, { [list]: oversized.items });
      expect(() => assertValidSettingsRegistrySnapshot(value)).toThrow(
        "incompatible settings protocol: invalid_registry",
      );
      expect([list, oversized.reads()]).toEqual([list, 0]);
    }
  });

  test("finds a hole without reading the items around it", () => {
    const value = registry();
    const holed = guarded(2);
    value.modules = holed.items as typeof value.modules;
    Reflect.deleteProperty(value.modules, 1);
    expect(() => assertValidSettingsRegistrySnapshot(value)).toThrow(
      "incompatible settings protocol: invalid_shape",
    );
    expect(holed.reads()).toBe(0);
  });

  test("admits exactly the identifiers Rust admits", () => {
    for (const id of ["_internal", ".hidden", ":scoped", "-dashed", "a".repeat(128)]) {
      expect(withModule(id)).not.toThrow();
    }
    for (const id of ["", "app/module", "App", "a".repeat(129)]) {
      expect(withModule(id)).toThrow("incompatible settings protocol: invalid_identity");
    }
  });
});
