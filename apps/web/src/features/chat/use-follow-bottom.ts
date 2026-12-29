import { type RefObject, useCallback, useEffect, useRef } from 'react';

/** This close to the end counts as reading the end. */
const NEAR = 80;

const toEnd = () => window.scrollTo(0, document.documentElement.scrollHeight);

/**
 * Keeps the end of the page in view while the content of `ref` grows, but only while the reader is
 * there: once they scroll up, nothing new pulls them down. The result goes back to the end.
 */
export function useFollowBottom(ref: RefObject<HTMLElement | null>, ready: boolean) {
  const following = useRef(true);

  useEffect(() => {
    const content = ref.current;
    if (!ready || !content) return;
    const scrolled = () => {
      const { scrollHeight } = document.documentElement;
      following.current = window.innerHeight + window.scrollY >= scrollHeight - NEAR;
    };
    const grown = () => {
      if (following.current) toEnd();
    };
    window.addEventListener('scroll', scrolled, { passive: true });
    const resize = new ResizeObserver(grown);
    resize.observe(content);
    const changes = new MutationObserver(grown);
    changes.observe(content, { childList: true, subtree: true, characterData: true });
    grown();
    return () => {
      window.removeEventListener('scroll', scrolled);
      resize.disconnect();
      changes.disconnect();
    };
  }, [ref, ready]);

  return useCallback(() => {
    following.current = true;
    toEnd();
  }, []);
}
