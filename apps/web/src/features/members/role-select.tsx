import { useState } from 'react';
import { Select } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';

/**
 * Saves as soon as a role is chosen. A refused change goes back to the role the person still has,
 * with the reason beside it.
 */
export function RoleSelect<
  Role extends 'owner' | 'admin' | 'member' | 'analyst' | 'viewer',
>(props: {
  scope: 'organization' | 'workspace';
  name: string;
  role: Role;
  options: readonly Role[];
  onChange: (role: Role) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const [pending, setPending] = useState<Role>();
  const help: Record<string, string> = t.roleHelp[props.scope];

  async function change(role: Role) {
    setPending(role);
    await run(async () => {
      await props.onChange(role);
    });
    setPending(undefined);
  }

  return (
    <div className="grid w-full content-start gap-1 sm:w-64">
      <Select
        label={fill(t.members.roleOf, { name: props.name })}
        hideLabel
        hint={help[pending ?? props.role]}
        value={pending ?? props.role}
        disabled={busy}
        onChange={(event) => void change(event.target.value as Role)}
      >
        {props.options.map((role) => (
          <option key={role} value={role}>
            {t.roles[role]}
          </option>
        ))}
      </Select>
      <ErrorText error={error} />
    </div>
  );
}
