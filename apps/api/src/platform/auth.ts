import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from './env.js';

export type Role = 'admin' | 'finance' | 'controller' | 'examiner' | 'candidate';

export interface SessionUser {
  sub: string;
  role: Role;
  name: string;
  applicantId?: string;
}

export const DEMO_USERS: Array<{ username: string; password: string; user: SessionUser }> = [
  { username: 'admin', password: 'pariksha-admin', user: { sub: 'u-admin', role: 'admin', name: 'Ananya Mehta' } },
  { username: 'finance', password: 'pariksha-finance', user: { sub: 'u-finance', role: 'finance', name: 'Rohan Kulkarni' } },
  { username: 'controller', password: 'pariksha-controller', user: { sub: 'u-controller', role: 'controller', name: 'Dr. Meera Iyer' } },
  { username: 'examiner', password: 'pariksha-examiner', user: { sub: 'u-examiner', role: 'examiner', name: 'Subject Expert Panel' } },
];

function b64url(input: Buffer | string) {
  return Buffer.from(input).toString('base64url');
}

export function signToken(user: SessionUser, ttlSeconds = 60 * 60 * 24 * 7): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ ...user, iat: now, exp: now + ttlSeconds }));
  const sig = createHmac('sha256', env.AUTH_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token: string): SessionUser | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = createHmac('sha256', env.AUTH_SECRET).update(`${header}.${body}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload as SessionUser;
  } catch {
    return null;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
      traceId: string;
      rawBody?: string;
    }
  }
}

export function traceMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header('x-trace-id');
  req.traceId = incoming && /^[a-zA-Z0-9_.-]{4,80}$/.test(incoming)
    ? incoming
    : `tr_${Math.random().toString(16).slice(2, 12)}`;
  res.setHeader('x-trace-id', req.traceId);
  next();
}

export function extractUser(req: Request): SessionUser | null {
  const header = req.header('authorization');
  if (!header?.startsWith('Bearer ')) return null;
  return verifyToken(header.slice(7));
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const user = extractUser(req);
  if (user) req.user = user;
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = extractUser(req);
  if (!user) {
    res.status(401).json({ error: 'unauthorized', message: 'Sign in required' });
    return;
  }
  req.user = user;
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = extractUser(req);
    if (!user) {
      res.status(401).json({ error: 'unauthorized', message: 'Sign in required' });
      return;
    }
    if (!roles.includes(user.role)) {
      res.status(403).json({ error: 'forbidden', message: `Requires role: ${roles.join(' or ')}` });
      return;
    }
    req.user = user;
    next();
  };
}

export function signPayload(payload: string, secret: string) {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifyPayload(payload: string, signature: string, secret: string) {
  const expected = signPayload(payload, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
