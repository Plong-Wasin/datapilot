import type { Language } from '@/i18n';

/** A moment as the workspace counts its days. */
export const moment = (at: string, language: Language, timeZone: string) =>
  new Intl.DateTimeFormat(language === 'th' ? 'th-TH' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(at));
