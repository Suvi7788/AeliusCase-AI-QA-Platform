/** Errors the API maps to HTTP responses. Messages are safe to show to the user. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError(`${what} not found`, 404, 'NOT_FOUND');
export const badRequest = (msg: string, details?: unknown) => new AppError(msg, 400, 'BAD_REQUEST', details);
export const conflict = (msg: string, details?: unknown) => new AppError(msg, 409, 'CONFLICT', details);
export const forbidden = (msg: string) => new AppError(msg, 403, 'FORBIDDEN');
export const unavailable = (msg: string, code = 'NOT_CONFIGURED') => new AppError(msg, 503, code);
