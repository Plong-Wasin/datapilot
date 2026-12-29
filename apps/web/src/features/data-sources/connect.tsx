import { connectorType, modelSharing } from '@datapilot/contracts';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useForm } from '@/lib/use-form';
import { type Place, type SourceType, sourcesApi, type TestResult } from './api';
import {
  type Connection,
  ConnectionFields,
  connectionRules,
  emptyConnection,
} from './connection-fields';
import { Choice, Steps } from './controls';
import { TestOutcome } from './test-result';

type Sharing = 'schema_only' | 'schema_and_results';

const settingsOf = ({ name, port, ca, ...rest }: Connection) => ({
  ...rest,
  port: Number(port),
  ...(ca.trim() ? { ca } : {}),
});

/**
 * Choose the database, enter and test its details, choose what a model may see, save. Nothing is
 * stored before the last button; the rest of the flow (schema, tables) works from the saved source.
 */
export function ConnectSource({
  onSaved,
  sample,
  ...place
}: Place & { onSaved: (id: string) => void; sample?: ReactNode }) {
  const { t } = useI18n();
  const words = t.dataSources;
  const [step, setStep] = useState<'type' | 'details' | 'sharing'>('type');
  const [type, setType] = useState<SourceType>('postgresql');
  const [entered, setEntered] = useState<Connection>();
  const [result, setResult] = useState<TestResult>();
  const [sharing, setSharing] = useState<Sharing>();
  const [missing, setMissing] = useState(false);
  const test = useForm(connectionRules(false));
  const save = useAction();

  async function runTest(event: FormEvent<HTMLFormElement>) {
    setResult(undefined);
    await test.submit(event, async (values) => {
      const connection = values as Connection;
      setEntered(connection);
      setResult(
        await call(
          sourcesApi(place)['data-sources'].test.post({ ...settingsOf(connection), type }),
        ),
      );
    });
  }

  async function submitSharing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sharing) return setMissing(true);
    if (!entered) return;
    await save.run(async () => {
      const created = await call(
        sourcesApi(place)['data-sources'].post({
          ...settingsOf(entered),
          name: entered.name,
          type,
          modelSharing: sharing,
        }),
      );
      onSaved(created.id);
    });
  }

  if (step === 'type') {
    return (
      <form
        className="grid max-w-md gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          setStep('details');
        }}
      >
        <Steps current={1} />
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-lg font-semibold">{words.form.type}</legend>
          {connectorType.options.map((each) => (
            <Choice
              key={each}
              name="type"
              title={words.types[each]}
              help={words.form.typeHelp[each]}
              checked={type === each}
              onChange={() => {
                if (entered && entered.port === emptyConnection(type).port) {
                  setEntered({ ...entered, port: emptyConnection(each).port });
                }
                setType(each);
                setResult(undefined);
              }}
            />
          ))}
        </fieldset>
        <Button type="submit">{words.form.next}</Button>
        {sample}
      </form>
    );
  }

  if (step === 'details') {
    return (
      <div className="grid max-w-md gap-6">
        <Steps current={2} />
        <form
          method="post"
          noValidate
          onSubmit={runTest}
          // A result says nothing about details changed after it.
          onChange={() => setResult(undefined)}
          className="grid gap-4"
        >
          <ConnectionFields initial={entered ?? emptyConnection(type)} errors={test.errors} />
          <ErrorText error={test.formError} />
          <Button type="submit" variant={result?.ok ? 'outline' : 'default'} disabled={test.busy}>
            {test.busy ? words.form.testing : words.form.test}
          </Button>
        </form>
        {result ? (
          <TestOutcome result={result} type={type} database={entered?.database ?? ''} />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => setStep('type')}>
            {words.form.back}
          </Button>
          {result?.ok ? (
            <Button
              variant={result.canWrite ? 'outline' : 'default'}
              onClick={() => setStep('sharing')}
            >
              {result.canWrite ? words.result.writableAnyway : words.form.next}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <form className="grid max-w-md gap-6" noValidate onSubmit={submitSharing}>
      <Steps current={3} />
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-lg font-semibold">{words.sharing.legend}</legend>
        <p className="text-muted-foreground">{words.sharing.help}</p>
        {modelSharing.options.map((each) => (
          <Choice
            key={each}
            name="modelSharing"
            title={words.sharing[each]}
            help={words.sharing[`${each}Help`]}
            checked={sharing === each}
            onChange={() => {
              setSharing(each);
              setMissing(false);
            }}
          />
        ))}
      </fieldset>
      {missing ? (
        <p role="alert" className="text-destructive">
          {words.sharing.required}
        </p>
      ) : null}
      <ErrorText error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => setStep('details')}>
          {words.form.back}
        </Button>
        <Button type="submit" disabled={save.busy}>
          {words.form.save}
        </Button>
      </div>
    </form>
  );
}
