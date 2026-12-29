import { Select } from '@/components/ui/field';
import { type Language, useI18n } from '@/i18n';
import { THEMES, type Theme, useTheme } from '@/lib/theme';

export function Preferences() {
  const { t, language, setLanguage } = useI18n();
  const [theme, setTheme] = useTheme();
  return (
    <div className="grid grid-cols-2 gap-2 text-foreground">
      <Select
        label={t.preferences.language}
        hideLabel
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
        hideLabel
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
