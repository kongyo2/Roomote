import type { AcpToolCallPayload, AcpToolResultPayload } from '@roomote/types';

import type {
  AcpToolCallUiMessage,
  AcpToolResultUiMessage,
  AcpUiMessage,
} from './types';

export function isSubagentToolPayload(
  payload: AcpToolCallPayload | AcpToolResultPayload,
): boolean {
  return payload.kind === 'subagent' || payload.isSubagentSpawn === true;
}

export function isSubagentToolMessage(
  msg: AcpUiMessage,
): msg is AcpToolCallUiMessage | AcpToolResultUiMessage {
  return (
    (msg.kind === 'tool_call' || msg.kind === 'tool_result') &&
    isSubagentToolPayload(msg.data)
  );
}

export function isSubagentSpawnRowMessage(
  msg: AcpUiMessage,
): msg is AcpToolCallUiMessage | AcpToolResultUiMessage {
  return (
    (msg.kind === 'tool_call' || msg.kind === 'tool_result') &&
    msg.data.kind === 'subagent'
  );
}
