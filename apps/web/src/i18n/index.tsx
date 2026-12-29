import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { en, type Messages } from './en';
import { th } from './th';

export const LANGUAGES = { th, en } satisfies Record<string, Messages>;
export type Language = keyof typeof LANGUAGES;
export type { Messages };

const KEY = 'datapilot.language';

/** A saved choice wins; otherwise Thai when the browser asks for it, else English. */
export function detectLanguage(saved: string | null, preferred: readonly string[]): Language {
  if (saved === 'th' || saved === 'en') return saved;
  return preferred[0]?.toLowerCase().startsWith('th') ? 'th' : 'en';
}

/** Puts values into `{name}` slots. */
export const fill = (message: string, values: Record<string, string>) =>
  message.replace(/\{(\w+)\}/g, (slot, key) => values[key] ?? slot);

type I18n = { language: Language; t: Messages; setLanguage: (language: Language) => void };

const Context = createContext<I18n>({ language: 'en', t: en, setLanguage: () => {} });

export function I18nProvider(props: { children: ReactNode; initial?: Language }) {
  const [language, setState] = useState<Language>(
    () => props.initial ?? detectLanguage(localStorage.getItem(KEY), navigator.languages),
  );
  const setLanguage = useCallback((next: Language) => {
    localStorage.setItem(KEY, next);
    setState(next);
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return (
    <Context value={{ language, t: LANGUAGES[language], setLanguage }}>{props.children}</Context>
  );
}

export const useI18n = () => useContext(Context);
