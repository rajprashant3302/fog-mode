/** Client-side JWT session state stored in localStorage for signed-in passengers. */
import type { AuthResponse, PublicUser } from "@fogmode/contracts";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { ApiRequestError, api } from "./api";

const STORAGE_KEY = "fogmode.auth";

interface StoredSession {
  token: string;
  user: PublicUser;
}

interface AuthContextValue {
  token: string | null;
  user: PublicUser | null;
  loading: boolean;
  signInWithAuth: (auth: AuthResponse) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (
      typeof parsed.token !== "string" ||
      !parsed.user ||
      typeof parsed.user.userId !== "string"
    ) {
      return null;
    }
    return { token: parsed.token, user: parsed.user };
  } catch {
    return null;
  }
}

function writeStoredSession(session: StoredSession | null): void {
  try {
    if (!session) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // Private browsing or blocked storage: keep session in memory for the current tab.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [initial] = useState<StoredSession | null>(() => readStoredSession());
  const [token, setToken] = useState<string | null>(initial?.token ?? null);
  const [user, setUser] = useState<PublicUser | null>(initial?.user ?? null);
  const [loading, setLoading] = useState<boolean>(Boolean(initial?.token));

  const signInWithAuth = useCallback((auth: AuthResponse) => {
    setToken(auth.token);
    setUser(auth.user);
    setLoading(false);
    writeStoredSession({ token: auth.token, user: auth.user });
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setLoading(false);
    writeStoredSession(null);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    api
      .me(token, controller.signal)
      .then(({ user: freshUser }) => {
        setUser(freshUser);
        writeStoredSession({ token, user: freshUser });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiRequestError && error.status === 401) {
          logout();
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [token, logout]);

  return (
    <AuthContext.Provider value={{ token, user, loading, signInWithAuth, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
