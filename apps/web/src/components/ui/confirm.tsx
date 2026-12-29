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
  /** In place of "Cancel", where that word reads like the action. */
  cancelLabel?: string;
  trigger?: 'ghost' | 'outline' | 'destructive';
  /** For what takes nothing away: asked, but not in red. */
  calm?: boolean;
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
  const restore = useRef(false);

  useEffect(() => {
    if (!asking && restore.current) {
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
        className={trigger === 'destructive' || props.calm ? undefined : 'text-destructive'}
        aria-label={props.name}
        disabled={props.disabled}
        onClick={() => setAsking(true)}
      >
        {props.label}
      </Button>
    );
  }
  return (
    <ConfirmBox
      label={props.name ?? props.label}
      consequence={props.consequence}
      calm={props.calm}
      cancelLabel={props.cancelLabel ?? t.app.cancel}
      confirmLabel={props.confirmLabel}
      disabled={props.disabled}
      ready={ready}
      onCancel={() => close(true)}
      onConfirm={async () => {
        close(false);
        if (await props.onConfirm()) focusHeading();
        else opener.current?.focus();
      }}
    >
      {props.children}
    </ConfirmBox>
  );
}

/** The question itself, for a caller that decides when to ask. It takes the focus on Cancel. */
export function ConfirmBox(props: {
  label: string;
  consequence: string;
  cancelLabel: string;
  confirmLabel: string;
  disabled?: boolean;
  ready?: boolean;
  calm?: boolean;
  children?: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const consequenceId = useId();
  useEffect(() => cancel.current?.focus(), []);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would announce these as form fields.
    <div
      role="group"
      aria-label={props.label}
      aria-describedby={consequenceId}
      className={`grid basis-full gap-3 rounded-md border p-3 ${props.calm ? 'border-input' : 'border-destructive'}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape') props.onCancel();
      }}
    >
      <p id={consequenceId} className="whitespace-pre-line [overflow-wrap:anywhere]">
        {props.consequence}
      </p>
      {props.children}
      <div className="flex flex-wrap gap-2">
        <Button ref={cancel} variant="outline" onClick={props.onCancel}>
          {props.cancelLabel}
        </Button>
        <Button
          variant={props.calm ? 'default' : 'destructive'}
          className="min-w-0 break-words"
          disabled={props.disabled || props.ready === false}
          onClick={props.onConfirm}
        >
          {props.confirmLabel}
        </Button>
      </div>
    </div>
  );
}
