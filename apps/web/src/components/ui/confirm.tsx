import { useState } from 'react';
import { useI18n } from '@/i18n';
import { Button } from './button';

/** A second press in place, for what cannot be undone. No dialog to trap focus. */
export function Confirm(props: {
  label: string;
  /** Says which record, when `label` alone repeats down a list. */
  name?: string;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button
        variant="ghost"
        className="text-destructive"
        aria-label={props.name}
        disabled={props.disabled}
        onClick={() => setAsking(true)}
      >
        {props.label}
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap gap-2">
      <Button
        variant="destructive"
        autoFocus
        disabled={props.disabled}
        onClick={() => {
          setAsking(false);
          props.onConfirm();
        }}
      >
        {props.confirmLabel}
      </Button>
      <Button variant="outline" onClick={() => setAsking(false)}>
        {t.app.cancel}
      </Button>
    </span>
  );
}
