import type { ModelProvider, SuggestedModel } from '@datapilot/contracts';
import { useId } from 'react';
import { Field } from '@/components/ui/field';
import { useI18n } from '@/i18n';

export type Suggestions = Record<ModelProvider, SuggestedModel[]>;

/** A model's name: suggested ones to pick, and any other can be typed. */
export function ModelField(props: {
  provider: ModelProvider;
  suggested: Suggestions;
  value: string;
  onChange: (model: string) => void;
  error?: string;
}) {
  const { t } = useI18n();
  const list = useId();
  return (
    <>
      <Field
        label={t.models.choice.model}
        hint={t.models.choice.modelHint}
        list={list}
        error={props.error}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <datalist id={list}>
        {props.suggested[props.provider].map((each) => (
          <option key={each.model} value={each.model} />
        ))}
      </datalist>
    </>
  );
}
