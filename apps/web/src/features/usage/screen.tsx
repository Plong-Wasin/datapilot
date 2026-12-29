import { type ModelProvider, usagePriceInput } from '@datapilot/contracts';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Field, Select } from '@/components/ui/field';
import {
  Empty,
  ErrorText,
  LoadFailure,
  Loading,
  NoPermission,
  Page,
  Rows,
  Section,
} from '@/components/ui/states';
import { fill, type Language, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type Model, removePrice, type Summed, savePrice, type Usage, usage } from './api';

const locale = (language: Language) => (language === 'th' ? 'th-TH' : 'en-GB');

const count = (value: number, language: Language) =>
  new Intl.NumberFormat(locale(language)).format(value);

/** Small amounts keep the digits that tell them from nothing. */
const money = (amount: number, currency: string, language: Language) =>
  new Intl.NumberFormat(locale(language), {
    style: 'currency',
    currency,
    ...(amount > 0 && amount < 0.01 ? { maximumSignificantDigits: 2 } : {}),
  }).format(amount);

const monthName = (month: string, language: Language) =>
  new Intl.DateTimeFormat(locale(language), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`));

/** One line of a list: what it is, its tokens, then what else is known of it. */
function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className="grid gap-1 py-3">
      <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
      {children}
    </li>
  );
}

function Tokens({ of }: { of: { inputTokens: number; outputTokens: number } }) {
  const { t, language } = useI18n();
  return (
    <p className="tabular-nums">
      {fill(t.usage.tokens, {
        input: count(of.inputTokens, language),
        output: count(of.outputTokens, language),
      })}
    </p>
  );
}

/** One estimate for each currency, never a sum across them, and what is left out of them. */
function Estimates({ of }: { of: Summed }) {
  const { t, language } = useI18n();
  if (of.costs.length === 0) {
    return of.unpricedTokens > 0 ? (
      <p className="text-muted-foreground">{t.usage.noPrices}</p>
    ) : null;
  }
  return (
    <>
      {of.costs.map(({ currency, amount }) => (
        <p key={currency} className="font-semibold tabular-nums">
          {fill(t.usage.estimate, { amount: money(amount, currency, language) })}
        </p>
      ))}
      {of.unpricedTokens > 0 ? (
        <p className="text-muted-foreground">
          {fill(t.usage.unpriced, { tokens: count(of.unpricedTokens, language) })}
        </p>
      ) : null}
    </>
  );
}

function priceSentence(
  words: string,
  price: NonNullable<Model['price']>,
  language: Language,
): string {
  return fill(words, {
    input: money(price.inputPerMillion, price.currency, language),
    output: money(price.outputPerMillion, price.currency, language),
  });
}

function useModelName() {
  const { t } = useI18n();
  return ({ provider, model }: { provider: string; model: string }) => {
    const known = (t.models.providers as Record<string, string>)[provider];
    return model ? `${model} (${known ?? provider})` : t.usage.unknownModel;
  };
}

function PriceRow(props: { organizationId: string; model: Model; onChanged: () => Promise<void> }) {
  const { t, language } = useI18n();
  const words = t.usage;
  const name = useModelName();
  const { organizationId, model: found } = props;
  const { price } = found;
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [wrong, setWrong] = useState<string[]>([]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (field: string) => String(form.get(field) ?? '').trim();
    const amount = (field: string) => (text(field) ? Number(text(field)) : Number.NaN);
    const given = usagePriceInput.safeParse({
      provider: found.provider,
      model: found.model,
      inputPerMillion: amount('input'),
      outputPerMillion: amount('output'),
      currency: text('currency'),
    });
    if (!given.success) {
      setWrong(given.error.issues.map(({ path }) => String(path[0])));
      return;
    }
    setWrong([]);
    const saved = await action.run(async () => {
      await savePrice(organizationId, given.data);
      await props.onChanged();
    });
    if (saved) setOpen(false);
  }

  const label = fill(price ? words.changePriceNamed : words.setPriceNamed, { model: found.model });
  return (
    <Row name={name(found)}>
      <p className="text-muted-foreground">
        {price ? priceSentence(words.priceUsed, price, language) : words.noPrice}
      </p>
      {open ? (
        <form className="grid gap-3" onSubmit={submit} noValidate aria-label={label}>
          <div className="grid items-start gap-3 sm:grid-cols-3">
            <Field
              label={words.inputPrice}
              name="input"
              inputMode="decimal"
              defaultValue={price?.inputPerMillion}
              error={wrong.includes('inputPerMillion') ? words.badAmount : undefined}
              autoFocus
            />
            <Field
              label={words.outputPrice}
              name="output"
              inputMode="decimal"
              defaultValue={price?.outputPerMillion}
              error={wrong.includes('outputPerMillion') ? words.badAmount : undefined}
            />
            <Field
              label={words.currency}
              name="currency"
              maxLength={3}
              autoCapitalize="characters"
              defaultValue={price?.currency ?? 'USD'}
              hint={words.currencyHint}
              error={wrong.includes('currency') ? words.badCurrency : undefined}
            />
          </div>
          <ErrorText error={action.error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={action.busy}>
              {words.savePrice}
            </Button>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.app.cancel}
            </Button>
            {price ? (
              <Confirm
                label={words.removePrice}
                consequence={fill(words.removeConsequence, { model: found.model })}
                confirmLabel={words.removeConfirm}
                disabled={action.busy}
                onConfirm={async () => {
                  const removed = await action.run(async () => {
                    await removePrice(organizationId, {
                      provider: found.provider as ModelProvider,
                      model: found.model,
                    });
                    await props.onChanged();
                  });
                  if (removed) setOpen(false);
                  return removed;
                }}
              />
            ) : null}
          </div>
        </form>
      ) : (
        <Button
          variant="outline"
          className="justify-self-start"
          aria-label={label}
          onClick={() => setOpen(true)}
        >
          {price ? words.changePrice : words.setPrice}
        </Button>
      )}
    </Row>
  );
}

function Report(props: {
  data: Usage;
  organizationId: string;
  whole: boolean;
  canPrice: boolean;
  /** The month asked for, which may still be loading. */
  month: string | undefined;
  onMonth: (month: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { t, language } = useI18n();
  const words = t.usage;
  const name = useModelName();
  const { data, whole } = props;

  if (data.byMonth.length === 0) return <Empty>{words.empty}</Empty>;

  return (
    <>
      <Select
        label={words.month}
        className="max-w-60"
        value={props.month ?? data.month}
        onChange={(event) => props.onMonth(event.target.value)}
      >
        {data.byMonth.map(({ month }) => (
          <option key={month} value={month}>
            {monthName(month, language)}
          </option>
        ))}
      </Select>
      <Section title={words.total}>
        <Tokens of={data.totals} />
        <p className="text-muted-foreground">
          {fill(words.counts, {
            runs: count(data.totals.runs, language),
            tests: count(data.totals.tests, language),
          })}
        </p>
        <Estimates of={data.totals} />
      </Section>
      <Section title={words.byModel}>
        <Rows>
          {data.byModel.map((row) => (
            <Row key={`${row.provider}/${row.model}`} name={name(row)}>
              <Tokens of={row} />
              {row.price && row.cost !== null ? (
                <>
                  <p className="font-semibold tabular-nums">
                    {fill(words.estimate, {
                      amount: money(row.cost, row.price.currency, language),
                    })}
                  </p>
                  <p className="text-muted-foreground">
                    {priceSentence(words.priceUsed, row.price, language)}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">{words.noPrice}</p>
              )}
            </Row>
          ))}
        </Rows>
      </Section>
      {whole ? (
        <Section title={words.byWorkspace}>
          <Rows>
            {data.byWorkspace.map((row) => (
              <Row key={row.workspaceId ?? ''} name={row.name ?? words.unknownWorkspace}>
                <Tokens of={row} />
                <Estimates of={row} />
              </Row>
            ))}
          </Rows>
        </Section>
      ) : null}
      <Section title={words.byMember}>
        <Rows>
          {data.byMember.map((row) => (
            <Row key={row.userId} name={row.name ?? words.removedMember}>
              <Tokens of={row} />
              <p className="text-muted-foreground">
                {fill(words.counts, {
                  runs: count(row.runs, language),
                  tests: count(row.tests, language),
                })}
              </p>
              <Estimates of={row} />
            </Row>
          ))}
        </Rows>
      </Section>
      <Section title={words.byMonth}>
        <Rows>
          {data.byMonth.map((row) => (
            <Row key={row.month} name={monthName(row.month, language)}>
              <Tokens of={row} />
              <Estimates of={row} />
            </Row>
          ))}
        </Rows>
      </Section>
      {props.canPrice ? (
        <Section title={words.prices}>
          <p className="max-w-prose text-muted-foreground">{words.pricesHelp}</p>
          <Rows>
            {data.models
              .filter((model) => model.model)
              .map((model) => (
                <PriceRow
                  key={`${model.provider}/${model.model}`}
                  organizationId={props.organizationId}
                  model={model}
                  onChanged={props.onChanged}
                />
              ))}
          </Rows>
        </Section>
      ) : null}
    </>
  );
}

/** The organization's usage, or one workspace's. Members appear as counts only. */
export function UsageScreen(props: {
  organizationId: string;
  workspaceId?: string;
  allowed: boolean;
  /** Owners and admins of the organization enter prices. */
  canPrice: boolean;
}) {
  const { t } = useI18n();
  const words = t.usage;
  const { organizationId, workspaceId, allowed } = props;
  const [month, setMonth] = useState<string | undefined>();
  const place = `${organizationId}/${workspaceId ?? ''}/${allowed}`;
  const loaded = useLoad(`${place}/${month ?? ''}`, async () =>
    allowed ? usage(organizationId, workspaceId, month) : undefined,
  );

  // The month shown stays on screen, and in focus, while another one loads.
  const last = useRef<{ place: string; data: Usage }>(undefined);
  if (loaded.data) last.current = { place, data: loaded.data };
  const data = loaded.data ?? (last.current?.place === place ? last.current.data : undefined);

  if (!allowed) return <NoPermission />;
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  return (
    <Page title={words.title} help={workspaceId ? words.workspaceHelp : words.help}>
      {data ? (
        <Report
          data={data}
          month={month}
          organizationId={organizationId}
          whole={!workspaceId}
          canPrice={props.canPrice}
          onMonth={setMonth}
          onChanged={loaded.reload}
        />
      ) : (
        <Loading />
      )}
    </Page>
  );
}
