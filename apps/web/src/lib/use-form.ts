import { type FormEvent, useState } from 'react';
import { useI18n } from '@/i18n';
import { ApiError } from './api';
import { errorMessage } from './errors';
import { useAction } from './use-action';
import type { Rule } from './validate';

/**
 * A form whose problems sit beside their fields: the rules run first, and a refusal from the
 * server that is about one field (`refusals`, by code) is shown there too.
 */
export function useForm<Name extends string>(
  rules: Record<Name, Rule>,
  refusals: Record<string, NoInfer<Name>> = {},
) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const [problems, setProblems] = useState<Partial<Record<Name, Rule>>>({});
  const [values, setValues] = useState<Partial<Record<Name, string>>>({});

  const refused = error instanceof ApiError ? refusals[error.code] : undefined;
  const errors: Partial<Record<Name, string>> = {};
  for (const name of Object.keys(problems) as Name[]) {
    errors[name] = problems[name]?.(values[name] ?? '', t);
  }
  if (refused) errors[refused] = errorMessage(t, error);

  /** Checks every field, then sends. Returns whether it was sent and accepted. */
  async function submit(
    event: FormEvent<HTMLFormElement>,
    send: (values: Record<Name, string>) => Promise<void>,
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const names = Object.keys(rules) as Name[];
    const entered = Object.fromEntries(
      names.map((name) => [name, String(data.get(name) ?? '')]),
    ) as Record<Name, string>;
    const wrong = names.filter((name) => rules[name](entered[name], t));
    setValues(entered);
    setProblems(
      Object.fromEntries(wrong.map((name) => [name, rules[name]])) as Partial<Record<Name, Rule>>,
    );
    const [first] = wrong;
    if (first) {
      (form.elements.namedItem(first) as HTMLElement | null)?.focus();
      return false;
    }
    return run(() => send(entered));
  }

  return { busy, errors, formError: refused ? undefined : error, submit };
}
