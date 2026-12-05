import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api } from "./api";
import type { Me, Role } from "./types";

interface AuthCtx {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  login: (userId: string) => Promise<string>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

/** Session state from /api/auth/me (HttpOnly cookie — the SPA never sees the token). */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/auth/me"));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  const login = async (userId: string) => {
    const r = await api<{ home: string }>("/api/auth/demo-login", { json: { userId } });
    await refresh();
    return r.home;
  };
  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" });
    setMe({ user: null, demoMode: me?.demoMode ?? true });
  };
  return <Ctx.Provider value={{ me, loading, refresh, login, logout }}>{children}</Ctx.Provider>;
}

export const useAuth = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside AuthProvider");
  return c;
};

/** Route guard: sends anonymous users to /login, and users with the wrong role to their own home. */
export function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="grid h-dvh place-items-center font-mono text-sm text-slate-400">Loading…</div>;
  if (!me?.user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!roles.includes(me.user.role)) return <Navigate to={me.home ?? "/login"} replace />;
  return <>{children}</>;
}
