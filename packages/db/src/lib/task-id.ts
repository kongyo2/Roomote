export function generateTaskId(): string {
  const array = new BigUint64Array(1);
  crypto.getRandomValues(array);
  return array[0]!.toString(36).padStart(13, '0');
}
