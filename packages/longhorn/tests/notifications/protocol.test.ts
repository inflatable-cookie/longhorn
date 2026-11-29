import { describe, expect, test } from "bun:test";

import { OPAQUE_ID_RULE } from "../../src/core/generated/identifiers.ts";

import {
  assertValidNotificationChangedEvent,
  assertValidNotificationMutationCommand,
  assertValidNotificationMutationResult,
  assertValidNotificationSnapshotQuery,
  assertValidNotificationSnapshotResponse,
  NotificationProtocolValidationError,
} from "../../src/notifications/index.ts";
import { cloned, fixture } from "./support.ts";

describe("generated notification protocol", () => {
  test("accepts every Rust fixture value exactly", () => {
    assertValidNotificationSnapshotQuery(fixture.snapshotQuery);
    assertValidNotificationSnapshotResponse(fixture.snapshotResponse);
    fixture.mutationCommands.forEach(assertValidNotificationMutationCommand);
    fixture.mutationResults.forEach(assertValidNotificationMutationResult);
    fixture.changedEvents
      .filter((event) => event !== null)
      .forEach(assertValidNotificationChangedEvent);
  });

  test("applies the Rust identifier grammar to commands, nested fields, and events", () => {
    const query = cloned(fixture.snapshotQuery);
    query.requestId = "a".repeat(OPAQUE_ID_RULE.maximumBytes);
    assertValidNotificationSnapshotQuery(query);
    query.requestId += "a";
    expect(() => assertValidNotificationSnapshotQuery(query)).toThrow(/requestId.*opaque id/);

    const command = cloned(fixture.mutationCommands[0]!);
    if (command.kind !== "add") {
      throw new Error("expected an add command fixture");
    }
    command.draft.title = "An ordinary title!";
    assertValidNotificationMutationCommand(command);
    command.draft.causeId = "bad cause";
    expect(() => assertValidNotificationMutationCommand(command)).toThrow(/causeId.*opaque id/);

    const event = cloned(fixture.changedEvents.find((value) => value !== null)!);
    event.affectedNotificationIds = ["notification/invalid"];
    expect(() => assertValidNotificationChangedEvent(event)).toThrow(
      /affectedNotificationIds\[0\].*opaque id/,
    );
  });

  test("fails closed on future protocol, variants, and extra fields", () => {
    const future = cloned(fixture.snapshotQuery);
    future.protocolVersion = fixture.incompatibility.futureProtocolVersion as number;
    expect(() => assertValidNotificationSnapshotQuery(future)).toThrow(
      NotificationProtocolValidationError,
    );

    const command = cloned(fixture.mutationCommands[0]!) as unknown as Record<string, unknown>;
    command.kind = fixture.incompatibility.unknownMutationKind;
    expect(() => assertValidNotificationMutationCommand(command)).toThrow(
      NotificationProtocolValidationError,
    );

    const response = cloned(fixture.snapshotResponse) as unknown as Record<string, unknown>;
    response.productPayload = { secret: true };
    expect(() => assertValidNotificationSnapshotResponse(response)).toThrow(
      NotificationProtocolValidationError,
    );
  });
});
