import { hasHole } from "./record.ts";

/**
 * Whether JSON encoding carries `value` to Rust unchanged: nothing in it
 * throws, is dropped, turns into `null`, is rewritten by a `toJSON`, holds text
 * Rust cannot decode or nests more than `maximumDepth` arrays and records.
 */
export function isJsonValue(value: unknown, maximumDepth: number): boolean {
  return carries(value, new Set(), maximumDepth);
}

/** Rust strings are Unicode, so it cannot decode an unpaired surrogate. */
export function isUnicodeText(value: string): boolean {
  return !/\p{Surrogate}/u.test(value);
}

function carries(value: unknown, ancestors: Set<object>, depth: number): boolean {
  if (value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "string") {
    return isUnicodeText(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object" || depth === 0 || ancestors.has(value)) {
    return false;
  }
  if ("toJSON" in value && typeof value.toJSON === "function") {
    return false;
  }
  const keys = Reflect.ownKeys(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );
  let members: ReadonlyArray<unknown>;
  if (Array.isArray(value)) {
    // A hole encodes as `null` and a property beside the indices is dropped.
    if (keys.length !== value.length || hasHole(value)) {
      return false;
    }
    members = value;
  } else {
    // A plain object of any realm: its prototype, if any, is a root.
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
      return false;
    }
    if (keys.some((key) => typeof key !== "string" || !isUnicodeText(key))) {
      return false;
    }
    members = Object.values(value);
  }
  ancestors.add(value);
  const carried = members.every((member) => carries(member, ancestors, depth - 1));
  ancestors.delete(value);
  return carried;
}
