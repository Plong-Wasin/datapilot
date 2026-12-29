import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import { focusHeading } from '@/lib/navigation';
import { Button } from './button';

/**
 * A second step in place for what cannot be undone: it says what will happen, starts on Cancel,
 * closes on Escape and gives the focus back. No dialog to trap it.
 */
export function Confirm(props: {
  label: string;
  /** Says which record, when `label` alone repeats down a list. */
  name?: string;
  consequence: string;
  confirmLabel: string;
  trigger?: 'ghost' | 'outline' | 'destructive';
  disabled?: boolean;
  /** Extra proof, such as typing a name, and whether it has been given. */
  children?: ReactNode;
  ready?: boolean;
  onClose?: () => void;
  /** Resolves to whether it was done. */
  onConfirm: () => Promise<boolean>;
}) {
  const { t } = useI18n();
  const { trigger = 'ghost', ready = true } = props;
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const consequenceId = useId();

  useEffect(() => {
    if (asking) cancel.current?.focus();
    else if (restore.current) {
      restore.current = false;
      opener.current?.focus();
    }
  }, [asking]);

  function close(returnFocus: boolean) {
    restore.current = returnFocus;
    setAsking(false);
    props.onClose?.();
  }

  if (!asking) {
    return (
      <Button
        ref={opener}
        variant={trigger}
        className={trigger === 'destructive' ? undefined : 'text-destructive'}
        aria-label={props.name}
        disabled={props.disabled}
        onClick={() => setAsking(true)}
      >
        {props.label}
      </Button>
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would announce these as form fields.
    <div
      role="group"
      aria-label={props.name ?? props.label}
      aria-describedby={consequenceId}
      className="grid basis-full gap-3 rounded-md border border-destructive p-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close(true);
      }}
    >
      <p id={consequenceId}>{props.consequence}</p>
      {props.children}
      <div className="flex flex-wrap gap-2">
        <Button ref={cancel} variant="outline" onClick={() => close(true)}>
          {t.app.cancel}
        </Button>
        <Button
          variant="destructive"
          className="min-w-0 break-words"
          disabled={props.disabled || !ready}
          onClick={async () => {
            close(false);
            if (await props.onConfirm()) focusHeading();
            else opener.current?.focus();
          }}
        >
          {props.confirmLabel}
        </Button>
      </div>
    </div>
  );
}
