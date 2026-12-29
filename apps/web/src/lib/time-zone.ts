/** The zone of this browser, which a new workspace starts with. Absent when it names none. */
export function browserTimeZone(): string | undefined {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return timeZone === 'Etc/Unknown' ? undefined : timeZone;
}

/** How far a zone is from UTC at this moment, such as `GMT+07:00`. */
function offset(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' });
  return parts.formatToParts().find((part) => part.type === 'timeZoneName')?.value ?? '';
}

/** Every zone to choose from, `current` included even when this browser lists it otherwise. */
export function timeZoneChoices(current: string) {
  const names = new Set([current, 'UTC', ...Intl.supportedValuesOf('timeZone')]);
  return [...names].sort().map((name) => ({ name, label: `${name} (${offset(name)})` }));
}
