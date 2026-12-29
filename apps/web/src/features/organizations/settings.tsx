import type { Organization } from '@/components/shell/organization-context';
import { Confirm } from '@/components/ui/confirm';
import { ErrorText, Page, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { RenameForm } from './forms';

/** For owners and admins: only they can be told which member they are, which leaving needs. */
export function OrganizationSettings(props: {
  organization: Organization;
  selfEmail: string;
  onRenamed: () => void;
  onGone: () => void;
}) {
  const { t } = useI18n();
  const { organization } = props;
  const { busy, error, run } = useAction();
  const api = client.api.organizations({ organizationId: organization.id });
  const owner = organization.role === 'owner';

  async function leave() {
    const done = await run(async () => {
      const members = await call(api.members.get());
      const self = members.find((member) => member.email === props.selfEmail);
      await call(api.members({ memberId: self?.id ?? '' }).delete());
    });
    if (done) props.onGone();
  }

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
      <Section title={t.organizations.leave}>
        <p className="max-w-prose text-muted-foreground">{t.organizations.leaveHelp}</p>
        <div>
          <Confirm
            label={t.organizations.leave}
            confirmLabel={fill(t.organizations.leaveConfirm, { name: organization.name })}
            disabled={busy}
            onConfirm={() => void leave()}
          />
        </div>
      </Section>
      {owner ? (
        <Section title={t.organizations.delete}>
          <p className="max-w-prose text-muted-foreground">{t.organizations.deleteHelp}</p>
          <div>
            <Confirm
              label={t.organizations.delete}
              confirmLabel={fill(t.organizations.deleteConfirm, { name: organization.name })}
              disabled={busy}
              onConfirm={() =>
                void run(async () => {
                  await call(api.delete());
                  props.onGone();
                })
              }
            />
          </div>
        </Section>
      ) : null}
      <ErrorText error={error} />
    </Page>
  );
}
