// The numbers an answer's words state, compared by value: 07 is 7, 7% is 0.07, and a date is the
// same day in ISO, Thai or English, in the Christian or the Buddhist year.
// Known gap: numbers written as words ("seven", "เจ็ด") are not read.

export type Claim = {
  /** As it is named back to the model. */
  text: string;
  /** The value, or the parts of a date that are written. */
} & ({ value: string } | { year?: number; month?: number; day?: number });

const EN = 'January February March April May June July August September October November December'
  .split(' ')
  .map((name) => [name, name.slice(0, 3)]);
const TH = [
  ['มกราคม', 'ม\\.ค\\.'],
  ['กุมภาพันธ์', 'ก\\.พ\\.'],
  ['มีนาคม', 'มี\\.ค\\.'],
  ['เมษายน', 'เม\\.ย\\.'],
  ['พฤษภาคม', 'พ\\.ค\\.'],
  ['มิถุนายน', 'มิ\\.ย\\.'],
  ['กรกฎาคม', 'ก\\.ค\\.'],
  ['สิงหาคม', 'ส\\.ค\\.'],
  ['กันยายน', 'ก\\.ย\\.'],
  ['ตุลาคม', 'ต\\.ค\\.'],
  ['พฤศจิกายน', 'พ\\.ย\\.'],
  ['ธันวาคม', 'ธ\\.ค\\.'],
];
// English names keep their capital, so that "may" is not a month.
const MONTHS = EN.map(([full, short], at) => {
  const thai = TH[at]?.join('|');
  const sept = short === 'Sep' ? '|Sept' : '';
  return `(?<![A-Za-z])(?:${full}${sept}|${short})(?![A-Za-z])\\.?|${thai}`;
});
const MONTH = `(?:${MONTHS.join('|')})`;
const monthOf = (name: string) =>
  MONTHS.findIndex((pattern) => new RegExp(`^(?:${pattern})$`).test(name)) + 1;

const ERA = '(?:(?:พ\\.ศ\\.|ค\\.ศ\\.|ปี)\\s*)*';
const YEAR = '(?:19|2[0-9])\\d{2}(?![\\d.,]\\d|\\d)';
/** A year from 2400 is a Buddhist one. */
const christian = (year: number) => (year >= 2400 ? year - 543 : year);

const DATES: [RegExp, (found: string[]) => [string?, string?, string?]][] = [
  // year, month, day
  [/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, ([y, m, d]) => [y, m, d]],
  [
    new RegExp(`(?<![\\d.,])(\\d{1,2})(?:st|nd|rd|th)?\\s*(${MONTH})(?:\\s*${ERA}(${YEAR}))?`, 'g'),
    ([d, m, y]) => [y, String(monthOf(m as string)), d],
  ],
  [
    new RegExp(
      `(${MONTH})\\s*(\\d{1,2})(?:st|nd|rd|th)?(?![\\d]|[.,]\\d)(?:,?\\s*${ERA}(${YEAR}))?`,
      'g',
    ),
    ([m, d, y]) => [y, String(monthOf(m as string)), d],
  ],
  [
    new RegExp(`(${MONTH}),?\\s*${ERA}(${YEAR})`, 'g'),
    ([m, y]) => [y, String(monthOf(m as string))],
  ],
  [new RegExp(`พ\\.ศ\\.\\s*(${YEAR})`, 'g'), ([y]) => [y]],
];

/** A number without its leading and trailing zeros, its point moved `shift` places left. */
function canonical(written: string, shift: number): string {
  if (written.split('.').length > 2) return written;
  const [whole = '', fraction = ''] = written.split('.');
  const digits = `${'0'.repeat(shift)}${whole}${fraction}`;
  const point = digits.length - fraction.length - shift;
  const before = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const after = digits.slice(point).replace(/0+$/, '');
  return after ? `${before}.${after}` : before;
}

const NUMBER = /(ร้อยละ\s*)?(\p{Nd}+(?:[.,]\p{Nd}+)*)(\s*(?:%|percent(?![a-z])|เปอร์เซ็นต์))?/gu;

export function claimsOf(text: string): Claim[] {
  let rest = text
    .normalize('NFKC')
    .replace(/[๐-๙]/g, (digit) => String(digit.charCodeAt(0) - 0x0e50));
  const claims: Claim[] = [];
  for (const [pattern, read] of DATES) {
    rest = rest.replace(pattern, (found, ...groups: unknown[]) => {
      const [year, month, day] = read(groups.slice(0, -2) as string[]).map((part) =>
        part === undefined ? undefined : Number(part),
      );
      if ((day !== undefined && (day < 1 || day > 31)) || (month ?? 1) > 12) return found;
      claims.push({
        text: found.trim(),
        ...(year !== undefined && { year: christian(year) }),
        ...(month !== undefined && { month }),
        ...(day !== undefined && { day }),
      });
      return ' ';
    });
  }
  for (const [, before, written = '', after] of rest.matchAll(NUMBER)) {
    const plain = written.replaceAll(',', '');
    claims.push({
      text: after ? `${plain}%` : plain,
      value: canonical(plain, before || after ? 2 : 0),
    });
  }
  return claims;
}

const day = (year: number | '*', month: number | '*', date: number | '*') =>
  `${year}-${month}-${date}`;

/** Whether a claim says nothing that these did not. A date also says its month and its year. */
export function known(claims: Claim[]): (claim: Claim) => boolean {
  const values = new Set<string>();
  const dates = new Set<string>();
  for (const claim of claims) {
    if ('value' in claim) {
      values.add(claim.value);
      continue;
    }
    const { year = '*', month = '*', day: date = '*' } = claim;
    for (const y of [year, '*'] as const) {
      dates.add(day(y, month, date));
      dates.add(day(y, month, '*'));
    }
    if (year !== '*') {
      dates.add(day(year, '*', '*'));
      values.add(String(year)).add(String(year + 543));
    }
  }
  return (claim) => {
    if ('value' in claim) return values.has(claim.value);
    const { year = '*', month = '*', day: date = '*' } = claim;
    // A year alone may also have been said as a plain number.
    if (month === '*') return dates.has(day(year, '*', '*')) || values.has(String(year));
    return dates.has(day(year, month, date));
  };
}
