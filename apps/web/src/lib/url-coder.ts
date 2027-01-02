export function encodeRecord<T extends Record<string, unknown>>(
  data: T,
): string {
  return encodeURIComponent(btoa(JSON.stringify(data)));
}

export function decodeRecord<T extends Record<string, unknown>>(
  encodedData: string,
): T | undefined {
  try {
    return JSON.parse(atob(decodeURIComponent(encodedData))) as T;
  } catch (_error) {
    return undefined;
  }
}
