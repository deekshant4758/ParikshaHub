import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { env } from './env.js';

export interface ObjectStorage {
  put(key: string, body: Buffer | string, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  ensureBucket(): Promise<void>;
}

/** Local-disk S3 stand-in for development without an object store. */
class LocalStorage implements ObjectStorage {
  private root = resolve(process.cwd(), '.data/objects');
  private path(key: string) {
    return resolve(this.root, key.replace(/^\/+/, ''));
  }
  async ensureBucket() {
    await mkdir(this.root, { recursive: true });
  }
  async put(key: string, body: Buffer | string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
  }
  async get(key: string) {
    return readFile(this.path(key));
  }
}

/** S3-compatible storage: SeaweedFS locally, Cloudflare R2 in production. */
class S3Storage implements ObjectStorage {
  private client: S3Client;
  constructor() {
    this.client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
    });
  }
  async ensureBucket() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }));
      } catch (err) {
        // Some S3-compatible stores auto-create buckets or reject duplicate creates.
        console.warn('[storage] bucket ensure:', (err as Error).message);
      }
    }
  }
  async put(key: string, body: Buffer | string, contentType = 'application/octet-stream') {
    await this.client.send(
      new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: body, ContentType: contentType }),
    );
  }
  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
    const bytes = await res.Body!.transformToByteArray();
    return Buffer.from(bytes);
  }
}

export const storage: ObjectStorage = env.S3_ENDPOINT ? new S3Storage() : new LocalStorage();
