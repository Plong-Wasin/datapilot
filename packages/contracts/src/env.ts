import { z } from 'zod';

/** Values containing one of these are example values, never real secrets. */
const PLACEHOLDER = /change[-_ ]?me|placeholder|example|datapilot[-_]dev|your[-_]/i;

const encryptionKey = z
  .string()
  .refine(
    (value) => Buffer.from(value, 'base64').length === 32,
    'must be 32 random bytes in base64 (openssl rand -base64 32)',
  );

const KEY_ID = /^[A-Za-z0-9_-]+$/;

const list = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

/** `id:base64key` pairs, kept to decrypt what an earlier key encrypted. */
const oldKeys = list
  .pipe(
    z.array(
      z.string().refine((entry) => {
        const [id = '', key = ''] = entry.split(':');
        return KEY_ID.test(id) && encryptionKey.safeParse(key).success;
      }, 'must be a list of id:key pairs'),
    ),
  )
  .transform((entries) =>
    Object.fromEntries(entries.map((entry) => entry.split(':') as [string, string])),
  );

const address = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

const url = (...protocols: string[]) =>
  z.url({ protocol: new RegExp(`^(${protocols.join('|')})$`) });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** The one origin the browser uses, for cookies, origin checks and invitation links. */
  APP_URL: url('http', 'https').default('http://localhost:3001'),
  /** Comma separated addresses or CIDR ranges of proxies in front of the API. */
  TRUSTED_PROXIES: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  DATABASE_URL: url('postgres', 'postgresql'),
  REDIS_URL: url('redis', 'rediss'),
  BETTER_AUTH_SECRET: z.string().min(32, 'must be at least 32 characters'),
  ENCRYPTION_KEY: encryptionKey,
  ENCRYPTION_KEY_ID: z.string().regex(KEY_ID, 'may hold letters, digits, - and _').default('1'),
  ENCRYPTION_OLD_KEYS: oldKeys,
  /** The T-SQL parser service. Without it SQL Server queries are refused. */
  SQL_PARSER_URL: url('http', 'https').optional(),
  /** Private addresses or CIDR ranges that data sources may connect to (D6). */
  DATASOURCE_ALLOWED_ADDRESSES: list.pipe(z.array(address)),
  /** The operator's own access to model providers, offered to every organization. */
  PLATFORM_ANTHROPIC_API_KEY: z.string().optional(),
  PLATFORM_OPENAI_API_KEY: z.string().optional(),
  PLATFORM_GEMINI_API_KEY: z.string().optional(),
  PLATFORM_OPENROUTER_API_KEY: z.string().optional(),
  PLATFORM_OLLAMA_BASE_URL: url('http', 'https').optional(),
  PLATFORM_OLLAMA_API_KEY: z.string().optional(),
  /** Private addresses or CIDR ranges that an organization's Ollama server may have. */
  MODEL_ALLOWED_ADDRESSES: list.pipe(z.array(address)),
  /**
   * The bundled sample database, offered as "Try with a sample shop". `sslmode` may be `disable`,
   * `require` or `verify-full` (the default).
   */
  SAMPLE_DATA_SOURCE_URL: url('postgres', 'postgresql')
    .refine((value) => {
      const { username, password, pathname } = new URL(value);
      return Boolean(username && password && pathname.length > 1);
    }, 'must name a user, a password and a database')
    .optional(),
  /** How long a query result can be read. */
  RESULT_TTL_SECONDS: z.coerce.number().int().min(60).default(86_400),
  /** Concurrent queries per data source, across all processes. */
  QUERY_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(4),
});

export type Env = z.infer<typeof schema>;

export class EnvError extends Error {
  override name = 'EnvError';
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value) || PLACEHOLDER.test(Buffer.from(value, 'base64').toString());
}

/**
 * Validates the server environment. In production, example values are refused too.
 * Error messages name the variable and never repeat its value.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // An empty variable (`NAME=`) counts as unset.
  const present = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const parsed = schema.safeParse(present);
  const problems = parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);

  if (present.NODE_ENV === 'production' && parsed.success) {
    const env = parsed.data;
    for (const name of ['BETTER_AUTH_SECRET', 'ENCRYPTION_KEY'] as const) {
      if (isPlaceholder(env[name])) problems.push(`${name}: placeholder value`);
    }
    const password = decodeURIComponent(new URL(env.DATABASE_URL).password);
    if (!password) problems.push('DATABASE_URL: password is missing');
    else if (PLACEHOLDER.test(password)) problems.push('DATABASE_URL: placeholder password');
  }

  if (!parsed.success || problems.length > 0) {
    throw new EnvError(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
