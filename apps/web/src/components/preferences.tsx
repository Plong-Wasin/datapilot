import { Select } from '@/components/ui/field';
import { type Language, useI18n } from '@/i18n';
import { THEMES, type Theme, useTheme } from '@/lib/theme';

/** `compact` leaves the labels to screen readers: the chosen values name themselves. */
export function Preferences({ compact = false }: { compact?: boolean }) {
  const { t, language, setLanguage } = useI18n();
  const [theme, setTheme] = useTheme();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
      <Select
        label={t.preferences.language}
        hideLabel={compact}
        value={language}
        onChange={(event) => setLanguage(event.target.value as Language)}
      >
        <option value="th" lang="th">
          ไทย
        </option>
        <option value="en" lang="en">
          English
        </option>
      </Select>
      <Select
        label={t.preferences.theme}
        hideLabel={compact}
        value={theme}
        onChange={(event) => setTheme(event.target.value as Theme)}
      >
        {THEMES.map((value) => (
          <option key={value} value={value}>
            {t.preferences[value]}
          </option>
        ))}
      </Select>
    </div>
  );
}
