// The versions of an item: what each was, any two side by side, and the way back to an old one.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Select } from '@/components/ui/field';
import { Rows, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import type { Access, Item, Place, Version } from './api';
import { Difference } from './difference';
import type { Nav } from './nav';
import { useDay } from './parts';

export function History(props: {
  place: Place;
  item: Item;
  access: Access;
  nav: Nav;
  busy: boolean;
  onRestore: (version: Version) => Promise<boolean>;
  onSubmit: (version: Version) => void;
}) {
  const t = useI18n().t.knowledge;
  const day = useDay();
  const { item, access } = props;
  const active = item.state === 'active';
  const [picked, setPicked] = useState<{ from?: string; to?: string }>({});
  const find = (id: string | undefined, or: Version | undefined) =>
    item.versions.find((version) => version.id === id) ?? or;
  const to = find(picked.to, item.versions[0]);
  const from = find(picked.from, item.versions[1]);
  const label = (version: Version) => fill(t.history.row, { number: String(version.number) });

  return (
    <Section title={t.history.title}>
      <Rows>
        {item.versions.map((version) => {
          const settled = version.status !== 'draft' && version.status !== 'pending';
          return (
            <li key={version.id} className="grid gap-2 py-3">
              <p className="flex flex-wrap gap-x-4">
                <span className="font-medium">{label(version)}</span>
                <span>{t.states[version.status]}</span>
                <span className="text-muted-foreground">{day(version.createdAt)}</span>
              </p>
              <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {fill(version.origin === 'ai' ? t.history.byAi : t.history.byPerson, {
                  name: version.authorName ?? t.someone,
                })}
              </p>
              {version.reviewerEdited ? (
                <p className="text-sm text-muted-foreground">{t.history.reviewerEdited}</p>
              ) : null}
              {version.reviewNote ? (
                <p className="text-sm [overflow-wrap:anywhere]">
                  {fill(t.history.note, { note: version.reviewNote })}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2 empty:hidden">
                {access.write && active && version.status === 'draft' ? (
                  <Button
                    variant="outline"
                    disabled={props.busy}
                    onClick={() => props.onSubmit(version)}
                  >
                    {t.history.submit}
                  </Button>
                ) : null}
                {access.write && active && version.status === 'rejected'
                  ? props.nav.link(
                      {
                        screen: 'edit',
                        place: props.place,
                        itemId: item.id,
                        versionId: version.id,
                      },
                      t.startAgain,
                    )
                  : null}
                {access.write &&
                active &&
                settled &&
                version.status !== 'rejected' &&
                version.id !== item.approvedVersionId ? (
                  <Confirm
                    trigger="outline"
                    label={t.history.restore}
                    name={fill(t.history.restoreNamed, { number: String(version.number) })}
                    consequence={fill(
                      access.approve ? t.history.restoreApprove : t.history.restoreSubmit,
                      { number: String(version.number) },
                    )}
                    confirmLabel={t.history.restoreConfirm}
                    disabled={props.busy}
                    onConfirm={() => props.onRestore(version)}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </Rows>
      {from && to ? (
        <div className="grid min-w-0 gap-3">
          <h3 className="font-semibold">{t.history.compare}</h3>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ['from', t.history.from, from],
                ['to', t.history.to, to],
              ] as const
            ).map(([side, name, value]) => (
              <Select
                key={side}
                label={name}
                value={value.id}
                onChange={(event) => setPicked({ ...picked, [side]: event.target.value })}
              >
                {item.versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    {label(version)}
                  </option>
                ))}
              </Select>
            ))}
          </div>
          <Difference before={from} after={to} beforeLabel={label(from)} afterLabel={label(to)} />
        </div>
      ) : null}
    </Section>
  );
}
