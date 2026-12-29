import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { openRouterOn } from '@madison/core/madison/providers/openrouter';

/** A Madison without the switch (MADISON_OPENROUTER) has no route of OpenRouter. `name`: of a provider key, which counts only for `openrouter`; one that is still stored can be removed. */
export function requireOpenRouter(name = 'openrouter'): void {
  if (name === 'openrouter' && !openRouterOn(process.env))
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison has no OpenRouter' });
}
