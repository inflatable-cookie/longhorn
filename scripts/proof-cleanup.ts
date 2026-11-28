/** Dispose each registered resource even if a later allocation or cleanup fails. */
export async function withProofCleanup<T>(
  run: (register: (dispose: () => Promise<void>) => void) => Promise<T>,
): Promise<T> {
  const disposers: Array<() => Promise<void>> = [];
  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await run((dispose) => disposers.push(dispose)) };
  } catch (error) {
    result = { ok: false, error };
  }
  const failures: Array<unknown> = [];
  for (const dispose of disposers.reverse()) {
    try {
      await dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) {
    if (!result.ok) {
      failures.unshift(result.error);
    }
    throw new AggregateError(failures, "proof cleanup failed");
  }
  if (!result.ok) {
    throw result.error;
  }
  return result.value;
}
