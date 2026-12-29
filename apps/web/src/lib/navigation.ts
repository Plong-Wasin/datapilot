import { useEffect, useRef } from 'react';

let navigated = false;

/** Called when the path changes: the next heading to appear takes the focus. */
export const markNavigation = () => {
  navigated = true;
};

/** After an action removes what had the focus. */
export const focusHeading = () => document.querySelector<HTMLElement>('h1')?.focus();

/** For a page's `h1`: names the browser tab after it, and takes focus after a navigation. */
export function useHeading(title: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} - DataPilot`;
  }, [title]);
  useEffect(() => {
    if (!navigated) return;
    navigated = false;
    ref.current?.focus();
  }, []);
  return ref;
}

/**
 * The page to return to after signing in, when it is a path on this origin. Anything else is
 * ignored, so a crafted link cannot send someone elsewhere.
 */
export function safeNext(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/')) return undefined;
  const base = 'http://app.invalid';
  const url = new URL(value, base);
  // `//host` and `/\host` resolve to another origin.
  if (url.origin !== base || /^\/(sign-in|sign-up)\b/.test(url.pathname)) return undefined;
  return url.pathname + url.search + url.hash;
}
