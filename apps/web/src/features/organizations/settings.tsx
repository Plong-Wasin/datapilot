import { useState } from 'react';
import type { Contact, Organization } from '@/components/shell/organization-context';
import { Confirm } from '@/components/ui/confirm';
import { Field } from '@/components/ui/field';
import { ErrorText, Page, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { RenameForm } from './forms';

/** Everyone may leave; only an owner renames or deletes. */
export function OrganizationSettings(props: {
  organization: Organization;
  memberId: string;
  contacts: Contact[];
  onRenamed: () => void;
  onGone: () => void;
}) {
  const { t } = useI18n();
  const { organization } = props;
  const { busy, error, run } = useAction();
  const [typed, setTyped] = useState('');
  const api = client.api.organizations({ organizationId: organization.id });
  const owner = organization.role === 'owner';
  const onlyOwner = owner && props.contacts.filter((each) => each.role === 'owner').length === 1;

  const gone = (action: () => Promise<unknown>) => async () => {
    const done = await run(async () => {
      await action();
    });
    if (done) props.onGone();
    return done;
  };

  return (
    <Page title={t.organizations.settingsTitle}>
      {owner ? (
        <RenameForm
          label={t.organizations.rename}
          name={organization.name}
          onRename={async (name) => {
            await call(api.patch({ name }));
            props.onRenamed();
          }}
        />
      ) : (
        <p className="text-xl break-words">{organization.name}</p>
      )}
      <ErrorText error={error} />
      <Section title={t.organizations.leave}>
        {onlyOwner ? (
          <p className="max-w-prose text-muted-foreground">{t.organizations.onlyOwnerLeave}</p>
        ) : (
          <div className="flex">
            <Confirm
              label={t.organizations.leave}
              trigger="outline"
              consequence={t.organizations.leaveHelp}
              confirmLabel={fill(t.organizations.leaveConfirm, { name: organization.name })}
              disabled={busy}
              onConfirm={gone(() => call(api.members({ memberId: props.memberId }).delete()))}
            />
          </div>
        )}
      </Section>
      {owner ? (
        <Section title={t.organizations.delete}>
          <p className="max-w-prose text-muted-foreground">{t.organizations.deleteHelp}</p>
          <div className="flex max-w-md">
            <Confirm
              label={t.organizations.delete}
              trigger="destructive"
              consequence={t.organizations.deleteHelp}
              confirmLabel={fill(t.organizations.deleteConfirm, { name: organization.name })}
              disabled={busy}
              ready={typed === organization.name}
              onClose={() => setTyped('')}
              onConfirm={gone(() => call(api.delete()))}
            >
              {/* In no form: Enter here does nothing. */}
              <Field
                label={fill(t.organizations.deleteType, { name: organization.name })}
                value={typed}
                autoComplete="off"
                onChange={(event) => setTyped(event.target.value)}
              />
            </Confirm>
          </div>
        </Section>
      ) : null}
    </Page>
  );
}
