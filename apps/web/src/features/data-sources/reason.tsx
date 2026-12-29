import { useI18n } from '@/i18n';
import { reasonText } from './reasons';

/** Why something failed. What only the administrator can use is kept behind a disclosure. */
export function Reason({ code, message }: { code: string | null; message?: string | null }) {
  const { t } = useI18n();
  return (
    <>
      <p>{reasonText(t, code, message)}</p>
      {code === 'address_refused' ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center underline">
            {t.dataSources.forAdministrator}
          </summary>
          <p className="break-words">{t.dataSources.addressVariable}</p>
        </details>
      ) : null}
    </>
  );
}
