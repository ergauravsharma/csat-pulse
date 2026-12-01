/**
 * Who is signed in, available to every component through React context.
 *
 *   const { me, signIn, signOut } = useAuth();
 *
 * On page load we ask the API "who am I?" (/api/auth/me). The cookie is
 * httpOnly, so this question is the only way the page can know.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { MeResponse } from "@csat-pulse/shared";
import { fetchMe, login, logout, onSignedOut } from "./api";

type AuthState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "signed-in"; me: MeResponse };

interface AuthContextValue {
  state: AuthState;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  // On first load: are we already signed in (cookie from an earlier visit)?
  useEffect(() => {
    fetchMe()
      .then((me) => setState(me ? { status: "signed-in", me } : { status: "signed-out" }))
      .catch(() => setState({ status: "signed-out" }));
  }, []);

  // If any API call later says 401 (session expired / user disabled), go to the login page
  useEffect(() => onSignedOut(() => setState({ status: "signed-out" })), []);

  const signIn = useCallback(async (email: string, password: string) => {
    const me = await login(email, password); // throws with the API's message on failure
    setState({ status: "signed-in", me });
  }, []);

  const signOut = useCallback(async () => {
    await logout().catch(() => {}); // even if the call fails, forget the user here
    setState({ status: "signed-out" });
  }, []);

  return <AuthContext.Provider value={{ state, signIn, signOut }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth() must be used inside <AuthProvider>");
  return value;
}
