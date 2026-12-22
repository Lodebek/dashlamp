/**
 * Every failure a client can see. A route throws an ApiFailure; the top-level handler turns it into
 * `{ ok: false, errorCode, message }`. Anything else that escapes becomes a generic 500 whose body
 * never contains a stack trace, SQL, a file path or driver text.
 *
 * Messages are written for a person reading them on a phone: say what happened and what to do.
 */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

export const badRequest = (errorCode: string, message: string) => new ApiFailure(400, errorCode, message);
export const unauthorized = (errorCode: string, message: string, headers: Record<string, string> = {}) =>
  new ApiFailure(401, errorCode, message, headers);
export const forbidden = (errorCode: string, message: string) => new ApiFailure(403, errorCode, message);
export const notFound = (errorCode: string, message: string) => new ApiFailure(404, errorCode, message);
export const conflict = (errorCode: string, message: string) => new ApiFailure(409, errorCode, message);
export const gone = (errorCode: string, message: string) => new ApiFailure(410, errorCode, message);
export const unprocessable = (errorCode: string, message: string) => new ApiFailure(422, errorCode, message);
export const tooManyRequests = (retryAfterSeconds: number) =>
  new ApiFailure(429, 'rate_limited', `Too many attempts. Try again in ${retryAfterSeconds} seconds.`, {
    'retry-after': String(retryAfterSeconds),
  });

export const internalError = () =>
  new ApiFailure(500, 'internal_error', 'Something went wrong on our side. Nothing was changed by the failed step; please try again.');

/** Signed-in routes: no session, or the session is not valid. */
export const notSignedIn = () => unauthorized('not_signed_in', 'Please sign in.');

/** The route needs a sign-in newer than ServerConfig.freshAuthSeconds. */
export const signInAgain = () =>
  forbidden('fresh_sign_in_required', 'For your safety, this step needs a recent sign-in. Please sign in again, then retry.');
