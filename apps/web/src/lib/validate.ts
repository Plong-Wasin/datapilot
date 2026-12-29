import { fill, type Messages } from '@/i18n';

/** What is wrong with one field, as a sentence, or nothing. */
export type Rule = (value: string, t: Messages) => string | undefined;

export const NAME_LIMIT = 100;
const PASSWORD_LIMIT = 128;

export const nameRule: Rule = (value, t) => {
  if (!value) return t.fields.required;
  if (!value.trim()) return t.fields.blank;
  if (value.trim().length > NAME_LIMIT) {
    return fill(t.fields.tooLong, { max: String(NAME_LIMIT) });
  }
  return undefined;
};

export const emailRule: Rule = (value, t) => {
  if (!value.trim()) return t.fields.required;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.length <= 254
    ? undefined
    : t.fields.email;
};

export const newPasswordRule: Rule = (value, t) => {
  if (!value) return t.fields.required;
  if (value.length < 10) return t.fields.passwordShort;
  if (value.length > PASSWORD_LIMIT) {
    return fill(t.fields.passwordLong, { max: String(PASSWORD_LIMIT) });
  }
  return undefined;
};

export const requiredRule: Rule = (value, t) => (value ? undefined : t.fields.required);
export const chosenRule: Rule = (value, t) => (value ? undefined : t.fields.choose);
