/**
 * Whether JSON encoding carries `value` unchanged: nothing in it throws, is
 * dropped, turns into `null` or is rewritten by a `toJSON`.
 */
export function isJsonValue(value: unknown): boolean {
  return carries(value, new Set());
}

function carries(value: unknown, ancestors: Set<object>): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    return false;
  }
  if ("toJSON" in value && typeof value.toJSON === "function") {
    return false;
  }
  const keys = Reflect.ownKeys(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );
  let members: Array<unknown>;
  if (Array.isArray(value)) {
    // A property beside the indices is dropped. Copying turns a hole into
    // `undefined`, which is refused below.
    if (keys.length > value.length) {
      return false;
    }
    members = Array.from(value);
  } else {
    // A plain object of any realm: its prototype, if any, is a root.
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
      return false;
    }
    if (keys.some((key) => typeof key !== "string")) {
      return false;
    }
    members = Object.values(value);
  }
  ancestors.add(value);
  const carried = members.every((member) => carries(member, ancestors));
  ancestors.delete(value);
  return carried;
}
