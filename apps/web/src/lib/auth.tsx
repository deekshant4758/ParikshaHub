import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, apiFetch, getStoredToken } from './api';
import type { Role, SessionUser } from './format';

const TOKEN_KEY = 'parikshahub.token';
const USER_KEY = 'parikshahub.user';

interface AuthContextValue {
  user: SessionUser | null;
  token: string | null;
  ready: boolean;
  login: (username: string, password: string) => Promise<SessionUser>;
  loginCandidate: (applicationNo: string, dob: string) => Promise<SessionUser>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readUser(): SessionUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as SessionUser) : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(() => readUser());
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [ready, setReady] = useState(false);

  const persist = useCallback((nextToken: string, nextUser: SessionUser) => {
    localStorage.setItem(TOKEN_KEY, nextToken);
    localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    let alive = true;
    const onUnauthorized = () => logout();
    window.addEventListener('parikshahub:unauthorized', onUnauthorized);
    (async () => {
      if (token) {
        try {
          const res = await apiFetch<{ user: SessionUser }>('/api/auth/me', { token });
          if (alive) {
            const merged = { ...readUser(), ...res.user } as SessionUser;
            localStorage.setItem(USER_KEY, JSON.stringify(merged));
            setUser(merged);
          }
        } catch {
          /* keep cached identity if API is briefly unavailable; 401 clears it below */
        }
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
      window.removeEventListener('parikshahub:unauthorized', onUnauthorized);
    };
  }, [token, logout]);

  const login = useCallback(
    async (username: string, password: string) => {
      const res = await api.post<{ token: string; user: SessionUser }>(
        '/api/auth/login',
        { username, password },
        { token: null },
      );
      persist(res.token, res.user);
      return res.user;
    },
    [persist],
  );

  const loginCandidate = useCallback(
    async (applicationNo: string, dob: string) => {
      const res = await api.post<{ token: string; user: SessionUser }>(
        '/api/candidate/login',
        { applicationNo, dob },
        { token: null },
      );
      persist(res.token, res.user);
      return res.user;
    },
    [persist],
  );

  const value = useMemo(
    () => ({ user, token, ready, login, loginCandidate, logout }),
    [user, token, ready, login, loginCandidate, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export const STAFF_ROLES: Role[] = ['admin', 'controller', 'finance', 'examiner'];

export function isStaff(user: SessionUser | null): boolean {
  return !!user && STAFF_ROLES.includes(user.role);
}

export function roleLabel(role: Role | undefined) {
  switch (role) {
    case 'admin':
      return 'Board administrator';
    case 'controller':
      return 'Exam controller';
    case 'finance':
      return 'Finance officer';
    case 'examiner':
      return 'Subject expert';
    case 'candidate':
      return 'Candidate';
    default:
      return 'Guest';
  }
}

/** Permission helpers mirroring the API's requireRole guards. */
export const can = {
  ops: (r?: Role) => r === 'admin' || r === 'controller',
  money: (r?: Role) => r === 'admin' || r === 'finance' || r === 'controller',
  exam: (r?: Role) => r === 'admin' || r === 'controller' || r === 'examiner',
  admin: (r?: Role) => r === 'admin',
};
