import { CircleCheck } from 'lucide-react';
import { CopyButton } from '@/components/ui/copy-button';
import { fill, useI18n } from '@/i18n';
import type { SourceType, TestResult } from './api';
import { Code, Failure } from './controls';
import { grantedSchemas, type Privilege, readOnlySql } from './readonly-sql';
import { Reason } from './reason';

type Help = {
  type: SourceType;
  database: string;
  /** The schemas of the synced snapshot, when there is one. */
  schemas?: string[];
  findings?: Privilege[];
};

/** Why the credential can write, and the SQL that makes one which cannot. */
export function ReadOnlyHelp({ type, database, schemas, findings }: Help) {
  const { t } = useI18n();
  const words = t.dataSources.result;
  const granted = grantedSchemas(schemas, findings);
  const sql = readOnlySql(type, database, granted.schemas);
  return (
    <>
      <p>{words.writableHelp}</p>
      <Code label={words.sqlLabel}>{sql}</Code>
      <CopyButton text={sql} label={words.copySql} />
      <p className="text-sm break-words">{words.sqlHelp[type]}</p>
      {type === 'postgresql' ? (
        <p className="text-sm break-words">
          {fill(words.sqlSchemas[granted.source], { schemas: granted.schemas.join(', ') })}
        </p>
      ) : null}
    </>
  );
}

export function TestOutcome(props: {
  result: TestResult;
  type: SourceType;
  database: string;
  schemas?: string[];
}) {
  const { t } = useI18n();
  const words = t.dataSources.result;
  const { result } = props;
  if (!result.ok) {
    return (
      <Failure title={words.failed}>
        <Reason code={result.code} message={result.message} />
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
          <ReadOnlyHelp
            type={props.type}
            database={props.database}
            schemas={props.schemas}
            findings={result.writePrivileges}
          />
        </Failure>
      ) : null}
    </div>
  );
}
