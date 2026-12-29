import { tlsMode } from '@datapilot/contracts';
import { useState } from 'react';
import { Field, Select } from '@/components/ui/field';
import { Notice } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { nameRule, type Rule, requiredRule } from '@/lib/validate';
import type { SourceType } from './api';
import { TextArea } from './controls';

export type Connection = {
  name: string;
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  tls: 'verify' | 'unverified' | 'off';
  ca: string;
};

export const emptyConnection = (type: SourceType): Connection => ({
  name: '',
  host: '',
  port: type === 'postgresql' ? '5432' : '1433',
  database: '',
  user: '',
  password: '',
  tls: 'verify',
  ca: '',
});

const portRule: Rule = (value, t) =>
  /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535
    ? undefined
    : t.dataSources.form.portRule;

/** `password` may be left empty when one is saved already. */
export const connectionRules = (savedPassword: boolean) => ({
  name: nameRule,
  host: requiredRule,
  port: portRule,
  database: requiredRule,
  user: requiredRule,
  password: savedPassword ? () => undefined : requiredRule,
  tls: requiredRule,
  ca: () => undefined,
});

export function ConnectionFields(props: {
  initial: Connection;
  errors: Partial<Record<keyof Connection, string>>;
  savedPassword?: boolean;
}) {
  const { t } = useI18n();
  const words = t.dataSources.form;
  const { initial, errors } = props;
  const [tls, setTls] = useState(initial.tls);
  const text = (name: 'name' | 'host' | 'database' | 'user', hint?: string) => (
    <Field
      name={name}
      label={words[name]}
      hint={hint}
      defaultValue={initial[name]}
      error={errors[name]}
      autoComplete="off"
      autoCapitalize="none"
      required
    />
  );
  return (
    <>
      {text('name', words.nameHint)}
      {text('host', words.hostHint)}
      <Field
        name="port"
        label={words.port}
        inputMode="numeric"
        defaultValue={initial.port}
        error={errors.port}
        required
      />
      {text('database')}
      {text('user', words.userHint)}
      <Field
        name="password"
        type="password"
        label={words.password}
        hint={props.savedPassword ? words.passwordKeep : undefined}
        defaultValue={initial.password}
        error={errors.password}
        autoComplete="new-password"
        required={!props.savedPassword}
      />
      <Select
        name="tls"
        label={words.tls}
        value={tls}
        onChange={(event) => setTls(tlsMode.parse(event.target.value))}
      >
        {tlsMode.options.map((mode) => (
          <option key={mode} value={mode}>
            {words.tlsModes[mode]}
          </option>
        ))}
      </Select>
      {tls === 'verify' ? null : <Notice>{words.tlsWarning}</Notice>}
      {tls === 'off' ? null : (
        <details open={initial.ca !== ''}>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">
            {words.advanced}
          </summary>
          <TextArea name="ca" label={words.ca} hint={words.caHint} defaultValue={initial.ca} />
        </details>
      )}
    </>
  );
}
