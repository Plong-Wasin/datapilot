import { ORGANIZATION_ROLES, type OrganizationRole } from '@datapilot/contracts';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { ErrorText, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { RoleSelect } from './role-select';

export type Member = { id: string; name: string; email: string; role: OrganizationRole };

/** The roles this actor may hand out: none above their own. */
export const grantable = (actor: OrganizationRole) =>
  ORGANIZATION_ROLES.slice(ORGANIZATION_ROLES.indexOf(actor));

export function Person({ name, email, you }: { name: string; email: string; you?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="min-w-0 flex-1 basis-48">
      <p className="font-medium break-words">
        {name}
        {you ? <span className="text-muted-foreground"> ({t.members.you})</span> : null}
      </p>
      <p className="text-sm break-all text-muted-foreground">{email}</p>
    </div>
  );
}

export function OrganizationMemberList(props: {
  organizationId: string;
  actorRole: OrganizationRole;
  selfEmail: string;
  members: Member[];
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const api = client.api.organizations({ organizationId: props.organizationId });
  const owners = props.members.filter((member) => member.role === 'owner').length;

  return (
    <div className="grid gap-2">
      <ErrorText error={error} />
      <Rows>
        {props.members.map((member) => {
          // Only an owner changes an owner.
          const onlyOwner = member.role === 'owner' && owners === 1;
          const editable = !onlyOwner && (member.role !== 'owner' || props.actorRole === 'owner');
          const self = member.email === props.selfEmail;
          return (
            <li key={member.id} className="flex flex-wrap items-center gap-3 py-3">
              <Person name={member.name} email={member.email} you={self} />
              {editable ? (
                <RoleSelect
                  scope="organization"
                  name={member.name}
                  role={member.role}
                  options={grantable(props.actorRole)}
                  onChange={async (role) => {
                    await call(api.members({ memberId: member.id }).patch({ role }));
                    props.onChanged();
                  }}
                />
              ) : (
                <div className="grid w-full content-start gap-1 sm:w-64">
                  {/* As tall and as inset as the role selects beside it. */}
                  <p className="flex min-h-11 items-center px-3">{t.roles[member.role]}</p>
                  <p className="text-sm text-muted-foreground">
                    {t.roleHelp.organization[member.role]}
                  </p>
                  {onlyOwner ? (
                    <p className="text-sm text-muted-foreground">{t.members.onlyOwner}</p>
                  ) : null}
                </div>
              )}
              {editable && !self ? (
                <Confirm
                  label={t.members.remove}
                  name={fill(t.members.removeNamed, { name: member.name })}
                  consequence={t.members.removeHelp}
                  confirmLabel={fill(t.members.removeConfirm, { name: member.name })}
                  disabled={busy}
                  onConfirm={() =>
                    run(async () => {
                      await call(api.members({ memberId: member.id }).delete());
                      props.onChanged();
                    })
                  }
                />
              ) : (
                // Holds the place of Remove, so that the roles line up.
                <Button
                  variant="ghost"
                  className="invisible max-sm:hidden"
                  aria-hidden
                  tabIndex={-1}
                >
                  {t.members.remove}
                </Button>
              )}
            </li>
          );
        })}
      </Rows>
    </div>
  );
}
