/** An error whose code and message are safe to show to the person who caused it. */
export class AppError extends Error {
  override name = 'AppError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Ids a screen needs to point at what stood in the way. Never values. */
    readonly details?: Record<string, string>,
  ) {
    super(message);
  }
}
