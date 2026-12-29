import { expect, test } from 'bun:test';
import { detectLanguage, LANGUAGES } from '../i18n';
import { th } from '../i18n/th';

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

test('Thai copy uses one Thai word for schema, query and model provider', () => {
  const thai = JSON.stringify(th).replaceAll('\u2060', '');
  for (const word of ['สคีมา', 'คิวรี', 'ซิงก์', 'ผู้ให้บริการโมเดล']) {
    expect(thai).not.toContain(word);
  }
  for (const word of ['โครงสร้างตาราง', 'อัปเดตโครงสร้างตาราง', 'คำสั่ง SQL', 'ผู้ให้บริการ AI']) {
    expect(thai).toContain(word);
  }
});
