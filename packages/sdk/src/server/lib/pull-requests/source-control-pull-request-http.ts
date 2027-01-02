import { z } from 'zod';
import {
  formatResponseBody,
  type FetchImpl,
} from './source-control-pull-request-shared';

type SourceControlRequestMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';

export async function performSourceControlRequest({
  fetchImpl,
  method = 'GET',
  url,
  tokenHeader,
  body,
}: {
  fetchImpl: FetchImpl;
  method?: SourceControlRequestMethod;
  url: string;
  tokenHeader: { name: string; value: string };
  body?: Record<string, unknown>;
}): Promise<Response> {
  return fetchImpl(url, {
    method,
    headers: {
      Accept: 'application/json',
      [tokenHeader.name]: tokenHeader.value,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export async function buildSourceControlRequestFailureMessage(
  response: Response,
): Promise<string> {
  return `Source control API request failed: ${response.status} ${
    response.statusText
  }${await formatResponseBody(response)}`;
}

export async function requestSourceControlJson<T>({
  fetchImpl,
  method = 'GET',
  url,
  tokenHeader,
  body,
  schema,
  acceptedStatuses,
}: {
  fetchImpl: FetchImpl;
  method?: SourceControlRequestMethod;
  url: string;
  tokenHeader: { name: string; value: string };
  body?: Record<string, unknown>;
  schema: z.ZodType<T>;
  acceptedStatuses?: readonly number[];
}): Promise<T> {
  const response = await performSourceControlRequest({
    fetchImpl,
    method,
    url,
    tokenHeader,
    body,
  });

  const statuses = acceptedStatuses ?? [200, 201];

  if (!statuses.includes(response.status)) {
    throw new Error(await buildSourceControlRequestFailureMessage(response));
  }

  return schema.parse(await response.json());
}
