import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { simulatorConfig } from '../db/schema.js';
import { db } from '../platform/db.js';
import { env } from '../platform/env.js';

export type SimKey =
  | 'sms.dropRate'
  | 'sms.receiptDelayMs'
  | 'whatsapp.dropRate'
  | 'whatsapp.receiptDelayMs'
  | 'gateway.callbackDelayMs'
  | 'dept.retryBaseMs'
  | 'dept.retryMaxMs'
  | `dept.down.${string}`;

const DEFAULTS: Record<string, unknown> = {
  'sms.dropRate': env.SIM_SMS_DROP_RATE,
  'sms.receiptDelayMs': 400,
  'whatsapp.dropRate': 0.0,
  'whatsapp.receiptDelayMs': 1200,
  'gateway.callbackDelayMs': 0,
  'dept.retryBaseMs': 2000,
  'dept.retryMaxMs': 3600_000,
};

export async function getSimValue<T = unknown>(key: SimKey, fallback?: T): Promise<T> {
  const [row] = await db.select().from(simulatorConfig).where(eq(simulatorConfig.key, key)).limit(1);
  if (row) return ((row.value as { v?: T }).v ?? (key in DEFAULTS ? DEFAULTS[key] : fallback)) as T;
  return (key in DEFAULTS ? DEFAULTS[key] : fallback) as T;
}

export async function getSimNumber(key: SimKey, fallback = 0): Promise<number> {
  const v = await getSimValue<unknown>(key, fallback);
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function getSimBool(key: SimKey, fallback = false): Promise<boolean> {
  const v = await getSimValue<unknown>(key, fallback);
  return v === true || v === 'true' || v === 1;
}

export async function setSimValue(key: string, value: unknown) {
  await db
    .insert(simulatorConfig)
    .values({ key, value: { v: value } as Record<string, unknown>, updatedAt: new Date() })
    .onConflictDoUpdate({ target: simulatorConfig.key, set: { value: { v: value } as Record<string, unknown>, updatedAt: new Date() } });
  return { key, value };
}

export async function getAllSimConfig() {
  const rows = await db.select().from(simulatorConfig);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const r of rows) out[r.key] = (r.value as { v?: unknown }).v;
  return out;
}

/** Deterministic vendor decision so scenarios are repeatable from a seed. */
export function vendorDrops(messageId: string, dropRate: number): boolean {
  if (dropRate <= 0) return false;
  if (dropRate >= 1) return true;
  const h = createHash('sha256').update(messageId).digest();
  const n = h.readUInt32BE(0) / 0xffffffff;
  return n < dropRate;
}

export interface VendorReceipt {
  providerMessageId: string;
  accepted: boolean;
}

/** Simulated SMS vendor: accepts, may silently drop, receipts arrive late. */
export async function simulateSmsSend(notificationId: string, mobile: string, text: string): Promise<VendorReceipt> {
  const dropRate = await getSimNumber('sms.dropRate', env.SIM_SMS_DROP_RATE);
  const providerMessageId = `${vendorDrops(notificationId, dropRate) ? 'sms_drop' : 'sms_ok'}_${notificationId}`;
  void mobile;
  void text;
  return { providerMessageId, accepted: true };
}

export async function simulateSmsReceipt(providerMessageId: string): Promise<{ delivered: boolean }> {
  if (!providerMessageId) return { delivered: false };
  return { delivered: !providerMessageId.startsWith('sms_drop_') };
}

export async function simulateWhatsAppSend(notificationId: string, mobile: string, text: string): Promise<VendorReceipt> {
  const dropRate = await getSimNumber('whatsapp.dropRate', 0);
  const providerMessageId = `${vendorDrops(notificationId, dropRate) ? 'wa_drop' : 'wa_ok'}_${notificationId}`;
  void mobile;
  void text;
  return { providerMessageId, accepted: true };
}

export async function simulateWhatsAppReceipt(providerMessageId: string): Promise<{ delivered: boolean }> {
  if (!providerMessageId) return { delivered: false };
  return { delivered: !providerMessageId.startsWith('wa_drop_') };
}
