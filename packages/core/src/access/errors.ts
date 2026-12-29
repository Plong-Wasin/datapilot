import { AppError } from '../errors.ts';

/** Also the answer for another tenant's record, so that it cannot be told from a missing one. */
export const notFound = () => new AppError(404, 'NOT_FOUND', 'Not found');
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'You do not have permission');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An id from a request that is not a UUID names nothing; the database would reject it. In lower
 * case, as the database writes it, so that ids can be compared as text.
 */
export function parseId(id: string): string {
  if (!UUID.test(id)) throw notFound();
  return id.toLowerCase();
}
