import { CopyButton } from '@/components/ui/copy-button';
import { useMessages } from './messages';

/** A statement, wrapped so that all of it is read without scrolling sideways. */
export function SqlBlock({ sql }: { sql: string }) {
  const t = useMessages();
  return (
    <div className="grid min-w-0 gap-2">
      <pre className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm [overflow-wrap:anywhere]">
        <code>{sql}</code>
      </pre>
      <CopyButton text={sql} label={t.copySql} />
    </div>
  );
}
