export async function waitFor<T>(
  description: string,
  predicate: () => Promise<T | null>,
  timeoutMs = 60_000,
  intervalMs = 1_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value !== null) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }

    await sleep(intervalMs);
  }

  const suffix =
    lastError === undefined
      ? ''
      : `; last error: ${
          lastError instanceof Error ? lastError.message : String(lastError)
        }`;
  throw new Error(`Timed out waiting for ${description}${suffix}`);
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
