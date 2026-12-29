import { type ModelProvider, usagePriceInput } from '@datapilot/contracts';
import {
  type FormEvent,
  Fragment,
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { ConfirmBox } from '@/components/ui/confirm';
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

const money = (amount: number, currency: string, language: Language) =>
  new Intl.NumberFormat(locale(language), {
    style: 'currency',
    currency,
    // A price may be far under a hundredth, and keeps the digits that tell it from nothing.
    ...(amount > 0 && amount < 0.01 ? { maximumSignificantDigits: 2 } : {}),
  }).format(amount);

/** A cost under a hundredth says so, rather than showing digits that mean nothing. */
function useCost() {
  const { t, language } = useI18n();
  return (amount: number, currency: string) =>
    amount > 0 && amount < 0.01
      ? fill(t.usage.lessThan, { amount: money(0.01, currency, language) })
      : money(amount, currency, language);
}

/** Whether there is room to compare in columns. */
const WIDE = '(min-width: 768px)';
const useWide = () =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(WIDE);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    () => window.matchMedia(WIDE).matches,
    () => false,
  );

const monthName = (month: string, language: Language) =>
  new Intl.DateTimeFormat(locale(language), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`));

type Counted = { inputTokens: number; outputTokens: number };

type Line = Counted & {
  key: string;
  name: string;
  /** What else is known of who spent the tokens. */
  detail?: string;
  cost: ReactNode;
};

/** Tokens and cost for each name: columns to compare where there is room, else a list. */
function Breakdown({ of, lines }: { of: string; lines: Line[] }) {
  const { t, language } = useI18n();
  const words = t.usage;
  if (useWide()) {
    const head = 'px-3 py-2 align-bottom font-semibold';
    const figure = 'px-3 py-2 align-top text-right tabular-nums';
    return (
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-input">
            <th scope="col" className={`${head} text-left`}>
              {of}
            </th>
            <th scope="col" className={`${head} text-right`}>
              {words.inputColumn}
            </th>
            <th scope="col" className={`${head} text-right`}>
              {words.outputColumn}
            </th>
            <th scope="col" className={`${head} text-left`}>
              {words.costColumn}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.key} className="border-b border-border">
              <th
                scope="row"
                className="px-3 py-2 align-top text-left font-medium [overflow-wrap:anywhere]"
              >
                {line.name}
                {line.detail ? (
                  <span className="block text-sm font-normal text-muted-foreground">
                    {line.detail}
                  </span>
                ) : null}
              </th>
              <td className={figure}>{count(line.inputTokens, language)}</td>
              <td className={figure}>{count(line.outputTokens, language)}</td>
              <td className="px-3 py-2 align-top">{line.cost}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <Rows>
      {lines.map((line) => (
        <li key={line.key} className="grid gap-1 py-3">
          <p className="font-medium [overflow-wrap:anywhere]">{line.name}</p>
          <Tokens of={line} />
          {line.detail ? <p className="text-muted-foreground">{line.detail}</p> : null}
          {line.cost}
        </li>
      ))}
    </Rows>
  );
}

function Tokens({ of }: { of: Counted }) {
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
function Estimates({ of, canPrice }: { of: Summed; canPrice: boolean }) {
  const { t, language } = useI18n();
  const cost = useCost();
  const unpriced =
    of.unpricedTokens === 0
      ? null
      : of.costs.length === 0
        ? t.usage.noPrices
        : fill(t.usage.unpriced, { tokens: count(of.unpricedTokens, language) });
  return (
    <>
      {of.costs.map(({ currency, amount }) => (
        <p key={currency} className="font-semibold tabular-nums md:whitespace-nowrap">
          {cost(amount, currency)}
        </p>
      ))}
      {unpriced ? (
        <p className="text-muted-foreground">
          {canPrice ? unpriced : `${unpriced} ${t.usage.whoPrices}`}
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

const keyOf = ({ provider, model }: { provider: string; model: string }) => `${provider}/${model}`;

/** Baht and dollars first, then every currency in use, by code and name. */
function useCurrencies(language: Language) {
  return useMemo(() => {
    const names = new Intl.DisplayNames([locale(language)], { type: 'currency' });
    const first = ['THB', 'USD'];
    return [...first, ...Intl.supportedValuesOf('currency').filter((c) => !first.includes(c))].map(
      (code) => ({ code, label: `${code} · ${names.of(code) ?? code}` }),
    );
  }, [language]);
}

function PriceRow(props: {
  organizationId: string;
  model: Model;
  open: boolean;
  setOpen: (open: boolean) => void;
  onChanged: () => Promise<void>;
}) {
  const { t, language } = useI18n();
  const words = t.usage;
  const name = useModelName();
  const currencies = useCurrencies(language);
  const { organizationId, model: found, open, setOpen } = props;
  const { price } = found;
  const action = useAction();
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const remover = useRef<HTMLButtonElement>(null);
  const [wrong, setWrong] = useState<string[]>([]);

  const close = () => {
    setRemoving(false);
    setWrong([]);
    action.clear();
    setOpen(false);
  };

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
    setSaving(true);
    const saved = await action.run(async () => {
      await savePrice(organizationId, given.data);
      await props.onChanged();
    });
    setSaving(false);
    if (saved) setOpen(false);
  }

  const label = fill(price ? words.changePriceNamed : words.setPriceNamed, { model: found.model });
  return (
    <li className="grid gap-1 py-3">
      <p className="font-medium [overflow-wrap:anywhere]">{name(found)}</p>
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
            <Select label={words.currency} name="currency" defaultValue={price?.currency ?? 'USD'}>
              {currencies.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <ErrorText error={action.error} />
          {removing ? (
            <ConfirmBox
              label={words.removePrice}
              consequence={fill(words.removeConsequence, { model: found.model })}
              cancelLabel={t.app.cancel}
              confirmLabel={words.removeConfirm}
              disabled={action.busy}
              onCancel={() => {
                flushSync(() => setRemoving(false));
                remover.current?.focus();
              }}
              onConfirm={async () => {
                setRemoving(false);
                const removed = await action.run(async () => {
                  await removePrice(organizationId, {
                    provider: found.provider as ModelProvider,
                    model: found.model,
                  });
                  await props.onChanged();
                });
                if (removed) setOpen(false);
              }}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={action.busy}>
                {saving ? words.saving : words.savePrice}
              </Button>
              <Button variant="outline" onClick={close}>
                {t.app.cancel}
              </Button>
              {price ? (
                <Button
                  ref={remover}
                  variant="ghost"
                  className="text-destructive"
                  disabled={action.busy}
                  onClick={() => {
                    action.clear();
                    setRemoving(true);
                  }}
                >
                  {words.removePrice}
                </Button>
              ) : null}
            </div>
          )}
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
    </li>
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
  const cost = useCost();
  const [editing, setEditing] = useState<string>();
  const { data, whole } = props;

  if (data.byMonth.length === 0) return <Empty>{words.empty}</Empty>;

  const { totals } = data;
  const lacking = data.byModel.filter((row) => !row.price && row.model);
  // Work whose model was not kept: no price can be entered for it.
  const nameless = data.byModel
    .filter((row) => !row.price && !row.model)
    .reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
  const counts = (row: { runs: number; discoveries: number; tests: number }) =>
    [
      fill(words.runs, { count: count(row.runs, language) }),
      row.discoveries > 0
        ? fill(words.discoveries, { count: count(row.discoveries, language) })
        : null,
      fill(words.tests, { count: count(row.tests, language) }),
    ]
      .filter(Boolean)
      .join(' · ');
  const setPrice = (row: { provider: string; model: string }) => (
    <Button variant="outline" className="justify-self-start" onClick={() => setEditing(keyOf(row))}>
      {fill(words.setPriceNamed, { model: row.model })}
    </Button>
  );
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
        {totals.costs.map(({ currency, amount }) => (
          <p key={currency} className="text-3xl font-semibold tabular-nums break-words">
            {cost(amount, currency)}
          </p>
        ))}
        {totals.costs.length > 1 ? <p>{words.notConverted}</p> : null}
        {totals.unpricedTokens > 0 && totals.costs.length === 0 ? <p>{words.noPrices}</p> : null}
        {totals.unpricedTokens > 0 && totals.costs.length > 0
          ? lacking.map((row) => (
              <p key={keyOf(row)}>{fill(words.incomplete, { model: row.model })}</p>
            ))
          : null}
        {nameless > 0 && totals.costs.length > 0 ? (
          <p>{fill(words.unpriced, { tokens: count(nameless, language) })}</p>
        ) : null}
        {lacking.length > 0 ? (
          props.canPrice ? (
            <div className="flex flex-wrap gap-2">
              {lacking.map((row) => (
                <Fragment key={keyOf(row)}>{setPrice(row)}</Fragment>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground">{words.whoPrices}</p>
          )
        ) : null}
        <Tokens of={totals} />
        <p className="text-muted-foreground">{counts(totals)}</p>
      </Section>
      <Section title={words.byModel}>
        <Breakdown
          of={words.modelColumn}
          lines={data.byModel.map((row) => ({
            ...row,
            key: keyOf(row),
            name: name(row),
            cost:
              row.price && row.cost !== null ? (
                <>
                  <p className="font-semibold tabular-nums md:whitespace-nowrap">
                    {cost(row.cost, row.price.currency)}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {priceSentence(words.priceUsed, row.price, language)}
                  </p>
                </>
              ) : (
                <div className="grid gap-1">
                  <p className="text-muted-foreground">{words.noPrice}</p>
                  {props.canPrice && row.model ? (
                    <Button
                      variant="outline"
                      className="justify-self-start"
                      aria-label={fill(words.setPriceNamed, { model: row.model })}
                      onClick={() => setEditing(keyOf(row))}
                    >
                      {words.setPrice}
                    </Button>
                  ) : null}
                </div>
              ),
          }))}
        />
      </Section>
      {whole ? (
        <Section title={words.byWorkspace}>
          <Breakdown
            of={words.workspaceColumn}
            lines={data.byWorkspace.map((row) => ({
              ...row,
              key: row.workspaceId ?? (row.organizationWork ? 'organization' : ''),
              name: row.organizationWork ? words.orgWork : (row.name ?? words.unknownWorkspace),
              cost: <Estimates of={row} canPrice={props.canPrice} />,
            }))}
          />
        </Section>
      ) : null}
      <Section title={words.byMember}>
        <Breakdown
          of={words.memberColumn}
          lines={data.byMember.map((row) => ({
            ...row,
            key: row.userId,
            name: row.name ?? words.removedMember,
            detail: counts(row),
            cost: <Estimates of={row} canPrice={props.canPrice} />,
          }))}
        />
      </Section>
      <Section title={words.byMonth}>
        <Breakdown
          of={words.monthColumn}
          lines={data.byMonth.map((row) => ({
            ...row,
            key: row.month,
            name: monthName(row.month, language),
            cost: <Estimates of={row} canPrice={props.canPrice} />,
          }))}
        />
      </Section>
      {props.canPrice ? (
        <Section title={words.prices}>
          <p className="max-w-prose text-muted-foreground">{words.pricesHelp}</p>
          <Rows>
            {data.models
              .filter((model) => model.model)
              .map((model) => (
                <PriceRow
                  key={keyOf(model)}
                  organizationId={props.organizationId}
                  model={model}
                  open={editing === keyOf(model)}
                  setOpen={(open) => setEditing(open ? keyOf(model) : undefined)}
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
