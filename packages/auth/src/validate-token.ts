import type { AuthTokenContext, RunTokenContext } from '@roomote/types';

import { validateAuthToken } from './auth-token';
import { validateRunToken } from './run-token';

export async function validateToken(
  token: string,
): Promise<RunTokenContext | AuthTokenContext> {
  let runTokenError: unknown;

  try {
    return await validateRunToken(token);
  } catch (error) {
    runTokenError = error;
  }

  try {
    return await validateAuthToken(token);
  } catch (authTokenError) {
    const runMsg =
      runTokenError instanceof Error
        ? runTokenError.message
        : String(runTokenError);

    const authMsg =
      authTokenError instanceof Error
        ? authTokenError.message
        : String(authTokenError);

    throw new Error(
      `Token validation failed (run: ${runMsg}; auth: ${authMsg})`,
    );
  }
}
