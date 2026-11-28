import { describe, expect, test } from "bun:test";

import {
  assertValidCommandAvailabilitySnapshot,
  assertValidCommandCatalogue,
  assertValidCommandKeymapCommit,
  assertValidCommandKeymapPreview,
  COMMAND_MAXIMUM_ARGUMENT_DEPTH,
  CommandClient,
  CommandProtocolValidationError,
} from "../../src/commands/index.ts";
import type {
  CommandAvailabilitySnapshot,
  CommandCatalogueSnapshot,
  CommandDiscoveryRecord,
  CommandKeymapOverride,
  CommandKeymapPreview,
  CommandPorts,
} from "../../src/commands/index.ts";
import { availability, fixture } from "./support.ts";

/** A port serving one value of unchecked shape, as a custom port can. */
function serving<Value>(value: unknown) {
  return { load: async () => value as Value };
}

function ports(overrides: { availability?: unknown; catalogue?: unknown }): CommandPorts {
  return {
    catalogue: serving(overrides.catalogue ?? fixture.catalogue),
    availability: serving(overrides.availability ?? availability()),
    keymap: {
      ...serving(fixture.loadOutcomes[0]),
      preview: () => {
        throw new Error("the port must not be reached");
      },
    },
    executor: { execute: async () => ({ status: "succeeded" }) },
    nextRequestId: () => "request:one",
  };
}

function previewOf(override: CommandKeymapOverride): CommandKeymapPreview {
  return {
    protocolVersion: 1,
    registryGeneration: 1,
    keymapRevision: 1,
    activePresetId: "app:default",
    activePresetVersion: 1,
    patch: {
      activePresetId: null,
      clearOverrides: false,
      removeBindingIds: [],
      upsertOverrides: [override],
    },
  };
}

/** Both override variants that carry raw arguments. */
function overridesWith(raw: unknown, commandId = "app:open"): Array<CommandKeymapOverride> {
  const payload = {
    platform: "any",
    trigger: {
      code: "KeyO",
      modifiers: { primary: true, control: false, alt: false, shift: false, meta: false },
    },
    contextId: "global",
    commandId,
    arguments: raw,
  } as const;
  return [
    { kind: "replace", bindingId: "base:open", replacement: payload },
    { kind: "add", binding: { id: "user:open", ...payload } },
  ];
}

describe("commands injected-port boundary", () => {
  test("refuses a sparse array before it reaches the projectors", async () => {
    for (const [override, path] of [
      [{ availability: { ...availability(), records: sparse(1) } }, "$.records[0]"],
      [{ catalogue: { ...fixture.catalogue, commands: sparse(1) } }, "$.commands[0]"],
    ] as const) {
      await expect(new CommandClient(ports(override)).load()).rejects.toMatchObject({ path });
    }
  });

  test("refuses override arguments that JSON would drop, change or fail on", async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const extended = Object.assign([1], { extra: true });
    const refused: Array<[string, unknown]> = [
      ["undefined", undefined],
      ["bigint", 1n],
      ["nested bigint", { value: [1n] }],
      ["nested undefined", { value: undefined }],
      ["function", { run: () => 1 }],
      ["symbol", [Symbol("raw")]],
      ["symbol key", { [Symbol("raw")]: 1 }],
      ["not a number", { value: Number.NaN }],
      ["infinity", [Number.POSITIVE_INFINITY]],
      ["array hole", { list: sparse(1) }],
      ["array property", extended],
      ["class instance", new Map([["a", 1]])],
      ["date", { at: new Date(0) }],
      ["hidden toJSON", Object.defineProperty({}, "toJSON", { value: () => 1 })],
      ["cycle", cyclic],
    ];
    const admitted: Array<string> = [];
    for (const [label, raw] of refused) {
      for (const override of overridesWith(raw)) {
        try {
          assertValidCommandKeymapPreview(previewOf(override));
          admitted.push(`preview ${override.kind} ${label}`);
        } catch (error) {
          expect(error).toBeInstanceOf(CommandProtocolValidationError);
        }
        try {
          assertValidCommandKeymapCommit({
            protocolVersion: 1,
            requestId: "request:commit",
            evidence: {
              registryGeneration: 1,
              keymapRevision: 1,
              activePresetId: "app:default",
              activePresetVersion: 1,
              patchDigest: "0".repeat(64),
            },
            patch: previewOf(override).patch,
          });
          admitted.push(`commit ${override.kind} ${label}`);
        } catch (error) {
          expect(error).toBeInstanceOf(CommandProtocolValidationError);
        }
      }
    }
    expect(admitted).toEqual([]);

    const client = new CommandClient(ports({}));
    await expect(client.preview(previewOf(overridesWith(1n)[0]!))).rejects.toBeInstanceOf(
      CommandProtocolValidationError,
    );
  });

  test("refuses override strings and nesting Rust cannot decode", async () => {
    const intact = "🎛";
    const [high, low] = [intact.slice(0, 1), intact.slice(1)];
    const refused: Array<[string, Array<CommandKeymapOverride>]> = [
      ["high surrogate", overridesWith(high)],
      ["low surrogate", overridesWith([low])],
      ["reversed pair", overridesWith({ value: `${low}${high}` })],
      ["surrogate key", overridesWith({ [high]: 1 })],
      ["one level too deep", overridesWith(nested(COMMAND_MAXIMUM_ARGUMENT_DEPTH + 1))],
      ["far too deep", overridesWith(nested(100_000))],
      ["surrogate command id", overridesWith(null, `app:${high}`)],
    ];
    const client = new CommandClient(ports({}));
    for (const [label, overrides] of refused) {
      for (const override of overrides) {
        await expect(client.preview(previewOf(override)), label).rejects.toBeInstanceOf(
          CommandProtocolValidationError,
        );
      }
    }
    for (const raw of [intact, { [intact]: [intact] }, nested(COMMAND_MAXIMUM_ARGUMENT_DEPTH)]) {
      for (const override of overridesWith(raw)) {
        expect(() => assertValidCommandKeymapPreview(previewOf(override))).not.toThrow();
      }
    }
  });

  test("admits any arguments JSON carries unchanged", () => {
    const shared = { depth: 1 };
    const bare = Object.assign(Object.create(null) as object, { key: "value" });
    const data = { toJSON: "a field, not a method" };
    for (const raw of [null, false, 0, "", [], {}, bare, data, { a: [shared, shared, null] }]) {
      for (const override of overridesWith(raw)) {
        expect(() => assertValidCommandKeymapPreview(previewOf(override))).not.toThrow();
      }
    }
  });
});

describe("commands Rust value bounds", () => {
  const endpoint = 2 ** 63;
  // The spacing of doubles just beyond the endpoint.
  const step = 2048;

  test("holds integers to the i64 range, including its rounded endpoints", () => {
    expect(() =>
      assertValidCommandCatalogue(integerField(-endpoint, endpoint, endpoint)),
    ).not.toThrow();
    for (const outside of [1e30, -1e30, endpoint + step, -endpoint - step]) {
      expect(() => assertValidCommandCatalogue(integerField(outside, 0, 0))).toThrow(
        "kind.minimum",
      );
      expect(() => assertValidCommandCatalogue(integerField(0, outside, 0))).toThrow(
        "kind.maximum",
      );
      expect(() => assertValidCommandCatalogue(integerField(0, 0, outside))).toThrow(
        "default.value",
      );
    }
  });

  test("holds a keyword to the Rust byte limit", () => {
    expect(keyword("a".repeat(65_536))).not.toThrow();
    expect(keyword("a".repeat(65_537))).toThrow("keywords[0]");
    // Two bytes each, so the length alone would pass.
    expect(keyword("é".repeat(32_769))).toThrow("keywords[0]");
  });

  test("holds an availability snapshot to the Rust record limit", () => {
    expect(() => assertValidCommandAvailabilitySnapshot(availabilityOf(65_536))).not.toThrow();
    expect(() => assertValidCommandAvailabilitySnapshot(availabilityOf(65_537))).toThrow(
      "$.records",
    );
  });
});

function catalogueWith(change: Partial<CommandDiscoveryRecord>): CommandCatalogueSnapshot {
  const [command] = fixture.catalogue.commands;
  return { ...fixture.catalogue, commands: [{ ...command!, ...change }] };
}

function integerField(
  minimum: number,
  maximum: number,
  fallback: number,
): CommandCatalogueSnapshot {
  return catalogueWith({
    arguments: {
      shape: "object",
      fields: [
        {
          id: "count",
          required: false,
          default: { kind: "integer", value: fallback },
          kind: { kind: "integer", minimum, maximum },
        },
      ],
    },
  });
}

function keyword(value: string): () => void {
  return () => assertValidCommandCatalogue(catalogueWith({ keywords: [value] }));
}

function availabilityOf(count: number): CommandAvailabilitySnapshot {
  return {
    ...availability(),
    records: Array.from({ length: count }, (_, index) => ({
      commandId: `app:${String(index).padStart(6, "0")}`,
      availability: { state: "available", reason: null },
    })),
  };
}

type Nested = number | Array<Nested>;

/** A value inside `depth` arrays. */
function nested(depth: number): Nested {
  let value: Nested = 1;
  for (let level = 0; level < depth; level += 1) {
    value = [value];
  }
  return value;
}

function sparse(length: number): Array<unknown> {
  const values: Array<unknown> = [];
  values.length = length;
  return values;
}
