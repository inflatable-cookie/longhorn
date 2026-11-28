import { describe, expect, test } from "bun:test";

import {
  assertValidOperationCancellationCommand,
  assertValidOperationChangedEvent,
  assertValidOperationMutationCommand,
  assertValidOperationSnapshotQuery,
  assertValidOperationSnapshotResponse,
} from "../../src/operation/index.ts";
import { fixture } from "./support.ts";

// These ids are present, so a presence check admits them; Rust refuses both.
const refused = ["request/1", "a".repeat(129)];

describe("operation identifiers", () => {
  test("holds every request id to the opaque grammar", () => {
    const cases = [
      [assertValidOperationSnapshotQuery, fixture.snapshotQuery],
      [assertValidOperationSnapshotResponse, fixture.snapshotResponse],
      [assertValidOperationCancellationCommand, fixture.cancellationCommand],
      [assertValidOperationMutationCommand, fixture.mutationCommands[0]],
      [assertValidOperationChangedEvent, fixture.changedEvents[0]],
    ] as const;
    for (const [validate, payload] of cases) {
      expect(() => validate(payload)).not.toThrow();
      for (const requestId of refused) {
        expect(() => validate({ ...payload, requestId })).toThrow("$.requestId");
      }
    }
  });

  test("holds operation, kind, scope, retry and authority ids to it", () => {
    const command = fixture.mutationCommands.find((entry) => entry.kind === "register")!;
    for (const id of refused) {
      for (const key of ["operationId", "kindId", "scopeId", "retryOf"]) {
        expect(() => assertValidOperationMutationCommand({ ...command, [key]: id })).toThrow(
          `$.${key}`,
        );
      }
      expect(() =>
        assertValidOperationMutationCommand({
          ...command,
          authority: { ...command.authority, authorityId: id },
        }),
      ).toThrow("$.authority.authorityId");
    }
  });
});
