export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export type Logger = {
  [level in LogLevel]: (message: string, fields?: LogFields) => void;
} & { child: (fields: LogFields) => Logger };

const REDACTED = '[redacted]';
const ORDER: LogLevel[] = ['debug', 'info', 'warn', 'error'];
// Matched against the end of the key, so `accessToken` is hidden and `inputTokens` is not.
const SECRET_KEY = /(password|secret|token|apikey|authorization|cookies?|encryptionkey)$/;
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*:[^\s/]*@/gi;

/** Fields of a database error that quote the values of the row or of the statement. */
const VALUE_KEYS = new Set(['params', 'parameters', 'detail', 'where']);

const isSecretKey = (key: string) => SECRET_KEY.test(key.toLowerCase().replace(/[-_]/g, ''));

export function redact(value: unknown, seen = new Set<object>()): unknown {
  if (typeof value === 'string') return value.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object' || value === null) return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return '[circular]';

  seen.add(value);
  let out: unknown;
  if (Array.isArray(value)) {
    out = value.map((item) => redact(item, seen));
  } else {
    let entries: [string, unknown][] =
      value instanceof Map || value instanceof Headers
        ? [...value.entries()].map(([key, item]) => [String(key), item])
        : Object.entries(value);
    if (value instanceof Error) {
      // A failed statement carries its parameters, customers' rows among them, in a field, in its
      // message and at the head of its stack.
      const stack = value.stack?.replace(value.message, '');
      const frames = stack?.split('\n').filter((line) => /^\s+at /.test(line));
      entries = entries.filter(([key]) => !VALUE_KEYS.has(key));
      entries.push(
        ['name', value.name],
        ['message', value.message.replace(/\nparams: [\s\S]*$/, '')],
        ['stack', frames?.join('\n')],
      );
      if (value.cause !== undefined) entries.push(['cause', value.cause]);
    }
    out = Object.fromEntries(
      entries.map(([key, item]) => [key, isSecretKey(key) ? REDACTED : redact(item, seen)]),
    );
  }
  seen.delete(value);
  return out;
}

export function createLogger(
  options: { level?: LogLevel; write?: (line: string) => void; fields?: LogFields } = {},
): Logger {
  const { level = 'info', write = (line) => process.stdout.write(`${line}\n`), fields } = options;
  const at = (entryLevel: LogLevel) => (message: string, extra?: LogFields) => {
    if (ORDER.indexOf(entryLevel) < ORDER.indexOf(level)) return;
    const entry = redact({ ...fields, ...extra }) as LogFields;
    write(
      JSON.stringify({
        time: new Date().toISOString(),
        level: entryLevel,
        msg: redact(message),
        ...entry,
      }),
    );
  };
  return {
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    child: (more) => createLogger({ level, write, fields: { ...fields, ...more } }),
  };
}
