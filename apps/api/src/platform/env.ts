import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

for (const p of [resolve(process.cwd(), '../../.env'), resolve(process.cwd(), '.env')]) {
  if (existsSync(p)) dotenv.config({ path: p, override: false });
}

const bool = z
  .string()
  .optional()
  .transform((v) => v === '1' || v === 'true');

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default('postgres://pariksha:pariksha@localhost:55432/parikshahub'),
  REDIS_URL: z.string().default('redis://localhost:56379'),
  RABBIT_URL: z.string().optional().default(''),
  S3_ENDPOINT: z.string().optional().default(''),
  S3_ACCESS_KEY: z.string().optional().default('pariksha'),
  S3_SECRET_KEY: z.string().optional().default('pariksha-secret'),
  S3_BUCKET: z.string().default('parikshahub'),
  S3_REGION: z.string().default('us-east-1'),
  AUTH_SECRET: z.string().default('local-dev-auth-secret'),
  QR_SECRET: z.string().default('local-dev-qr-secret'),
  PUBLIC_BASE_URL: z.string().optional().default(''),
  DEPT_WEBHOOK_BASE_URL: z.string().optional().default(''),
  STATIC_DIR: z.string().optional().default(''),
  RUN_WORKERS: bool,
  SEED_DEMO: bool,
  SIM_SMS_RATE: z.coerce.number().default(100),
  SIM_SMS_DROP_RATE: z.coerce.number().default(0.02),
  SIM_GATEWAY_DUP_RATE: z.coerce.number().default(0.0),
  WEB_CONCURRENCY: z.coerce.number().default(1),
});

export const env = schema.parse(process.env);
export const isProd = env.NODE_ENV === 'production';
