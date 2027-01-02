import type { CallbackEvent } from '../run-task';

export function getCallbackEventKey(event: CallbackEvent): string {
  if (event.type === 'turn_started') {
    return event.type;
  }

  if (event.type === 'completion') {
    return `${event.type}:${event.text}`;
  }

  if (event.type === 'reasoning') {
    return `${event.type}:${event.text}`;
  }

  if (event.type === 'text') {
    return `${event.type}:${event.text}`;
  }

  if (event.type === 'followup') {
    return `${event.type}:${event.question}:${JSON.stringify(event.suggestions)}`;
  }

  if (event.type === 'request_user_input') {
    return `${event.type}:${event.request.requestId}`;
  }

  if (event.type === 'request_user_input_response') {
    return `${event.type}:${event.response.requestId}:${event.response.resolution}:${JSON.stringify(event.response.answers)}`;
  }

  if (event.type === 'todo_update') {
    return `${event.type}:${JSON.stringify(event.todos)}`;
  }

  return `${event.type}:${JSON.stringify(event.usage)}`;
}
