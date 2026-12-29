import { z } from 'zod';
import { modelProvider } from './models.ts';

/** Without a month it is the newest one that has usage. */
export const usageQuery = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

export const usagePriceKey = z.object({
  provider: modelProvider,
  model: z.string().trim().min(1).max(200),
});

const perMillion = z.number().min(0).max(1_000_000);

/** What a million tokens cost, as the organization reads it on its provider's price list. */
export const usagePriceInput = usagePriceKey.extend({
  inputPerMillion: perMillion,
  outputPerMillion: perMillion,
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .refine((code) => Intl.supportedValuesOf('currency').includes(code), 'unknown currency'),
});

export type UsagePriceKey = z.infer<typeof usagePriceKey>;
export type UsagePriceInput = z.infer<typeof usagePriceInput>;
