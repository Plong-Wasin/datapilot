import { CircleCheck } from 'lucide-react';
import { fill, useI18n } from '@/i18n';
import type { SourceType, TestResult } from './api';
import { Code, Failure } from './controls';
import { readOnlySql } from './readonly-sql';
import { reasonText } from './reasons';

/** Why the credential can write, and the SQL that makes one which cannot. */
export function ReadOnlyHelp({ type, database }: { type: SourceType; database: string }) {
  const { t } = useI18n();
  return (
    <>
      <p>{t.dataSources.result.writableHelp}</p>
      <Code label={t.dataSources.result.sqlLabel}>{readOnlySql(type, database)}</Code>
      <p className="text-sm opacity-80">{t.dataSources.result.sqlHelp[type]}</p>
    </>
  );
}

export function TestOutcome(props: { result: TestResult; type: SourceType; database: string }) {
  const { t } = useI18n();
  const words = t.dataSources.result;
  const { result } = props;
  if (!result.ok) {
    return (
      <Failure title={words.failed}>
        <p>{reasonText(t, result.code, result.message)}</p>
      </Failure>
    );
  }
  return (
    <div className="grid gap-3">
      <p role="status" className="flex gap-2">
        <CircleCheck aria-hidden className="mt-1 size-4 shrink-0 text-primary" />
        {fill(words.ok, { version: result.serverVersion })}
      </p>
      {result.canWrite ? (
        <Failure title={words.writable}>
          <p>{words.found}</p>
          <ul className="list-disc pl-5">
            {result.writePrivileges.slice(0, 5).map((each) => (
              <li key={`${each.kind}/${each.privilege}`} className="break-words">
                {words.privilege[each.kind]}:{' '}
                {each.object
                  ? fill(words.on, { privilege: each.privilege, object: each.object })
                  : each.privilege}
              </li>
            ))}
          </ul>
          <ReadOnlyHelp type={props.type} database={props.database} />
        </Failure>
      ) : null}
    </div>
  );
}
