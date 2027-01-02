import { Agent, type Dispatcher } from 'undici';

const LONG_LIVED_STREAM_DISPATCHER: Dispatcher = new Agent({
  bodyTimeout: 0,
});

function withLongLivedStreamDispatcher<T extends RequestInit>(
  init: T,
): T & { dispatcher: Dispatcher } {
  return {
    ...init,
    dispatcher: LONG_LIVED_STREAM_DISPATCHER,
  };
}

export function fetchWithLongLivedStreamDispatcher<T extends RequestInit>(
  input: RequestInfo | URL,
  init: T,
): Promise<Response> {
  return fetch(input, withLongLivedStreamDispatcher(init));
}
