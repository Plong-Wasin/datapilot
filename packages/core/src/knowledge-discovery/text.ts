// The words of a discovery's proposals that no model writes.
import type { DiscoveryLanguage } from '@datapilot/contracts';

export const FIXED: Record<
  DiscoveryLanguage,
  { inferred: (column: string, key: string) => string; described: string }
> = {
  en: {
    inferred: (column, key) =>
      `"${column}" has the name and type of the primary key "${key}", and no foreign key declares it.`,
    described: 'Written by a model from the names, types and comments of the schema.',
  },
  th: {
    inferred: (column, key) =>
      `"${column}" มีชื่อและชนิดข้อมูลตรงกับคีย์หลัก "${key}" แต่ไม่มี foreign key ประกาศไว้`,
    described: 'โมเดลเขียนจากชื่อ ชนิดข้อมูล และคำอธิบายในโครงสร้างตาราง',
  },
};
