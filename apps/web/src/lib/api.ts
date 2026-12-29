import type { App } from '@datapilot/api';
import { treaty } from '@elysiajs/eden';

/** Typed client: routes and response shapes come from the API's own types. */
export const api = treaty<App>(import.meta.env.VITE_API_URL ?? 'http://localhost:3000');
