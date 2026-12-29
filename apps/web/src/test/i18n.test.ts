import { expect, test } from 'bun:test';
import { detectLanguage, LANGUAGES } from '../i18n';

function keys(value: object, prefix = ''): string[] {
  return Object.entries(value).flatMap(([key, each]) =>
    typeof each === 'string' ? [prefix + key] : keys(each, `${prefix}${key}.`),
  );
}

const slots = (message: string) => [...message.matchAll(/\{\w+\}/g)].map(String).sort();

const read = (messages: object, path: string) =>
  path.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], messages);

test('both languages hold the same keys, with text and the same slots', () => {
  const english = keys(LANGUAGES.en).sort();
  expect(keys(LANGUAGES.th).sort()).toEqual(english);
  for (const key of english) {
    const [en, th] = [read(LANGUAGES.en, key), read(LANGUAGES.th, key)] as [string, string];
    expect(th.trim()).not.toBe('');
    expect(slots(th)).toEqual(slots(en));
  }
});

test('Thai is the default when the browser asks for it, and a saved choice wins', () => {
  expect(detectLanguage(null, ['th-TH', 'en'])).toBe('th');
  expect(detectLanguage(null, ['ja', 'th'])).toBe('en');
  expect(detectLanguage('en', ['th-TH'])).toBe('en');
});
