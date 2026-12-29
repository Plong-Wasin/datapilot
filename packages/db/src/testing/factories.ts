// Factories live here. Each ticket that adds a table adds its factory beside this one.
import { randomUUID } from 'node:crypto';

/** A value no other test, file or run produces: use it for names, emails and Redis prefixes. */
export const unique = (label: string) => `${label}-${randomUUID().slice(0, 8)}`;
