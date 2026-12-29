// A DOM for component tests. Import it before `@testing-library/react`.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type * as TestingLibrary from '@testing-library/react';

export const APP_ORIGIN = 'http://app.test';

// The API under test runs in this process and needs the runtime's own HTTP classes: the DOM's
// `Request` drops the cookie header, as a browser would.
const native = {
  fetch: globalThis.fetch,
  Request: globalThis.Request,
  Response: globalThis.Response,
  Headers: globalThis.Headers,
  AbortController: globalThis.AbortController,
  AbortSignal: globalThis.AbortSignal,
  ReadableStream: globalThis.ReadableStream,
  TextEncoder: globalThis.TextEncoder,
  TextDecoder: globalThis.TextDecoder,
  Blob: globalThis.Blob,
};

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: `${APP_ORIGIN}/` });
  Object.assign(globalThis, native);
}

// Loaded here, after the DOM exists: it binds `screen` to the document as it is first read, and
// static imports are not guaranteed to be read in the order written.
const library: typeof TestingLibrary = require('@testing-library/react');
export const { cleanup, fireEvent, render, screen, waitFor, within } = library;

// A busy machine needs longer than the second a wait has by default. In a wait, compare to
// `true` and not elements: each try that fails prints the whole page, which takes seconds.
library.configure({ asyncUtilTimeout: 5000 });
