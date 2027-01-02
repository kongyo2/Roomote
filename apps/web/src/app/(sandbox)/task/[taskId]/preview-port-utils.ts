import { SYSTEM_PORT_NAMES } from '@roomote/types';

export function shouldIncludeInPreviewServiceList(portName: string): boolean {
  return !SYSTEM_PORT_NAMES.has(portName.toUpperCase());
}

export function hasPreviewServiceListEntries(
  portNames: readonly string[],
): boolean {
  return portNames.some(shouldIncludeInPreviewServiceList);
}

export function humanizePortName(portName: string): string {
  return portName
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}
