export const VOICE_AUTOSTART_QUERY_PARAM = 'voice';
const VOICE_AUTOSTART_QUERY_VALUE = '1';

export function sessionPathWithVoiceAutostart(sessionId: string): string {
  return `/sessions/${sessionId}?${VOICE_AUTOSTART_QUERY_PARAM}=${VOICE_AUTOSTART_QUERY_VALUE}`;
}

export function hasVoiceAutostartFlag(
  searchParams: Record<string, string | string[] | undefined> | undefined,
): boolean {
  return (
    searchParams?.[VOICE_AUTOSTART_QUERY_PARAM] === VOICE_AUTOSTART_QUERY_VALUE
  );
}
