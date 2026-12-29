import { Auth0Provider, useAuth0 } from "@auth0/auth0-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { logApi } from "../api/http";
import { fetchUserRole } from "../api/client";
import {
  getAccessToken,
  getJwksUrl,
  getNextRenewalDelayMs,
  JWT_REFRESH_MARGIN_SECONDS,
  normalizeTokenError,
  registerTokenProvider,
  secondsUntilExpiry
} from "./tokenManager";

export type AppRole = "superadmin" | "supervisor" | "ingesta" | "contador";

export interface AppUser {
  id: string;
  name: string;
  email: string;
  picture?: string;
  role: AppRole;
}

export interface AppAuthState {
  auth0Configured: boolean;
  isLoading: boolean;
  isAuthenticated: boolean;
  user: AppUser | null;
  error: string | null;
  /** Aviso recuperable de renovación de token; nunca implica cierre de sesión automático. */
  sessionNotice: string | null;
  login: () => void;
  signup: () => void;
  logout: () => void;
  enterPreviewMode: () => void;
  retrySession: () => void;
}

const AUTH0_DOMAIN = (import.meta.env.VITE_AUTH0_DOMAIN ?? "").trim();
const AUTH0_CLIENT_ID = (import.meta.env.VITE_AUTH0_CLIENT_ID ?? "").trim();
const AUTH0_AUDIENCE = (import.meta.env.VITE_AUTH0_AUDIENCE ?? "").trim();
const IS_AUTH0_CONFIGURED = Boolean(AUTH0_DOMAIN && AUTH0_CLIENT_ID);

if (IS_AUTH0_CONFIGURED && !AUTH0_AUDIENCE) {
  logApi(
    "auth",
    "warn",
    "VITE_AUTH0_AUDIENCE no configurada: Auth0 emitirá un token opaco. Configúrala para JWT RS256 y validación JWKS con auto-refresh en el backend.",
    { jwks: getJwksUrl() }
  );
}

function parseEmailList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
}

const SUPERADMIN_EMAILS = parseEmailList(import.meta.env.VITE_SUPERADMIN_EMAILS);
const INGESTION_EMAILS = parseEmailList(import.meta.env.VITE_INGESTION_EMAILS);

function translateAuthError(rawMessage: string | undefined): string | null {
  if (!rawMessage) {
    return null;
  }
  const lower = rawMessage.toLowerCase();
  if (lower.includes("invalid state")) {
    return "Tu sesión de inicio expiró o se abrió desde otra pestaña. Haz clic nuevamente en Iniciar sesión.";
  }
  if (lower.includes("access_denied") || lower.includes("cancelled") || lower.includes("canceled")) {
    return "Inicio de sesión cancelado. Puedes intentarlo de nuevo cuando gustes.";
  }
  if (lower.includes("login_required") || lower.includes("consent_required")) {
    return "Necesitas volver a iniciar sesión para continuar.";
  }
  if (lower.includes("network") || lower.includes("failed to fetch")) {
    return "No pudimos conectar con el servicio de acceso. Revisa tu conexión e inténtalo nuevamente.";
  }
  return "No se pudo completar el acceso en este momento. Intenta iniciar sesión nuevamente.";
}

/** Normaliza cualquier rol proveniente de Auth0 o del backend a los 4 roles soportados. */
function normalizeRole(raw: unknown): AppRole {
  const value = String(raw ?? "").trim().toLowerCase();
  if (["superadmin", "super_admin", "admin", "administrator"].includes(value)) {
    return "superadmin";
  }
  if (["supervisor", "supervisor_general"].includes(value)) {
    return "supervisor";
  }
  if (["ingesta", "ingestion", "curador", "curator"].includes(value)) {
    return "ingesta";
  }
  return "contador";
}

function resolveUserRole(email: string, rawUser: Record<string, unknown>): AppRole {
  const claimRoles = rawUser["https://taxconfe.pe/roles"] ?? rawUser["roles"];
  if (Array.isArray(claimRoles)) {
    const roles = claimRoles.map(normalizeRole);
    if (roles.includes("superadmin")) {
      return "superadmin";
    }
    if (roles.includes("supervisor")) {
      return "supervisor";
    }
    if (roles.includes("ingesta")) {
      return "ingesta";
    }
  }
  const normalized = email.trim().toLowerCase();
  if (normalized && SUPERADMIN_EMAILS.has(normalized)) {
    return "superadmin";
  }
  if (normalized && INGESTION_EMAILS.has(normalized)) {
    return "ingesta";
  }
  return "contador";
}

const AppAuthContext = createContext<AppAuthState | null>(null);

function Auth0ConnectedBridge({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated, user, error, loginWithRedirect, logout, getAccessTokenSilently } = useAuth0();
  const [dbRole, setDbRole] = useState<AppRole | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  // Registra el proveedor de tokens usado por el cliente API (refresh silencioso + dedupe).
  useEffect(() => {
    if (!isAuthenticated) {
      registerTokenProvider(null);
      setSessionNotice(null);
      return;
    }
    registerTokenProvider({
      getToken: async ({ forceRefresh } = {}) => {
        const token = await getAccessTokenSilently({
          cacheMode: forceRefresh ? "off" : "on",
          timeoutInSeconds: 15
        });
        return token ?? null;
      },
      onRenewalFailed: (info) => {
        if (info.kind === "auth_required") {
          setSessionNotice(
            "Tu sesión requiere renovación para seguir consultando. Tus conversaciones siguen guardadas; vuelve a autenticarte cuando lo desees."
          );
        }
      }
    });
    return () => registerTokenProvider(null);
  }, [isAuthenticated, getAccessTokenSilently]);

  // Renovación proactiva antes del vencimiento del JWT RS256 (sin logout).
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleRenewal = async () => {
      clearTimer();
      try {
        const token = await getAccessToken();
        if (cancelled || !token) {
          return;
        }
        const delayMs = getNextRenewalDelayMs(token);
        timerId = window.setTimeout(() => {
          void (async () => {
            await getAccessToken({ forceRefresh: true });
            if (!cancelled) {
              await scheduleRenewal();
            }
          })();
        }, delayMs);
        logApi("auth", "debug", "Renovación silenciosa programada", {
          inSeconds: Math.round(delayMs / 1000),
          jwks: getJwksUrl()
        });
      } catch (error) {
        const info = normalizeTokenError(error);
        logApi("auth", "warn", "No se pudo programar la renovación de token", { code: info.code });
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState !== "visible" || cancelled) {
        return;
      }
      void (async () => {
        const token = await getAccessToken({ forceRefresh: false });
        if (cancelled) {
          return;
        }
        const remaining = secondsUntilExpiry(token);
        if (token && remaining !== null && remaining <= JWT_REFRESH_MARGIN_SECONDS * 2) {
          await getAccessToken({ forceRefresh: true });
        }
        await scheduleRenewal();
      })();
    };

    void scheduleRenewal();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [isAuthenticated]);

  useEffect(() => {
    let active = true;
    if (!isAuthenticated || !user?.email) {
      setDbRole(null);
      return;
    }
    void fetchUserRole(user.email)
      .then((res) => {
        if (active) {
          setDbRole(normalizeRole(res.role));
        }
      })
      .catch(() => {
        if (active) {
          setDbRole(null);
        }
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated, user?.email]);

  useEffect(() => {
    if (error && error.message.toLowerCase().includes("invalid state")) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [error]);

  const fallbackRole = user
    ? resolveUserRole(user.email ?? "", user as Record<string, unknown>)
    : "contador";

  const mappedUser: AppUser | null =
    isAuthenticated && user
      ? {
          id: user.sub ?? user.email ?? "usuario_auth0",
          name: user.name ?? user.email ?? "Contador",
          email: user.email ?? "",
          picture: user.picture,
          role: dbRole ?? fallbackRole
        }
      : null;

  const value: AppAuthState = {
    auth0Configured: true,
    isLoading,
    isAuthenticated,
    user: mappedUser,
    error: translateAuthError(error?.message),
    sessionNotice,
    login: () => {
      void loginWithRedirect({
        authorizationParams: {
          prompt: "login",
          ui_locales: "es"
        }
      });
    },
    signup: () => {
      void loginWithRedirect({
        authorizationParams: {
          prompt: "login",
          screen_hint: "signup",
          ui_locales: "es"
        }
      });
    },
    logout: () => {
      registerTokenProvider(null);
      logout({
        logoutParams: {
          returnTo: window.location.origin
        }
      });
    },
    enterPreviewMode: () => {
      void loginWithRedirect({
        authorizationParams: {
          ui_locales: "es"
        }
      });
    },
    retrySession: () => {
      void loginWithRedirect({
        authorizationParams: {
          ui_locales: "es"
        }
      });
    }
  };

  return <AppAuthContext.Provider value={value}>{children}</AppAuthContext.Provider>;
}

function LocalPreviewBridge({ children }: { children: ReactNode }) {
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    registerTokenProvider(null);
    return () => registerTokenProvider(null);
  }, []);

  const value: AppAuthState = {
    auth0Configured: false,
    isLoading: false,
    isAuthenticated: entered,
    user: entered
      ? {
          id: "contador_demo",
          name: "Contador Especialista",
          email: "modo.preview@taxconfe.pe",
          role: "superadmin"
        }
      : null,
    error: null,
    sessionNotice: null,
    login: () => setEntered(true),
    signup: () => setEntered(true),
    logout: () => setEntered(false),
    enterPreviewMode: () => setEntered(true),
    retrySession: () => setEntered(true)
  };

  return <AppAuthContext.Provider value={value}>{children}</AppAuthContext.Provider>;
}

export function AppAuthProvider({ children }: { children: ReactNode }) {
  if (!IS_AUTH0_CONFIGURED) {
    return <LocalPreviewBridge>{children}</LocalPreviewBridge>;
  }

  return (
    <Auth0Provider
      domain={AUTH0_DOMAIN}
      clientId={AUTH0_CLIENT_ID}
      cacheLocation="memory"
      useRefreshTokens={true}
      useRefreshTokensFallback={true}
      leeway={60}
      httpTimeoutInSeconds={15}
      authorizeTimeoutInSeconds={20}
      authorizationParams={{
        redirect_uri: window.location.origin,
        ui_locales: "es",
        scope: "openid profile email offline_access",
        ...(AUTH0_AUDIENCE ? { audience: AUTH0_AUDIENCE } : {})
      }}
    >
      <Auth0ConnectedBridge>{children}</Auth0ConnectedBridge>
    </Auth0Provider>
  );
}

export function useAppAuth(): AppAuthState {
  const ctx = useContext(AppAuthContext);
  if (!ctx) {
    throw new Error("useAppAuth debe usarse dentro de AppAuthProvider");
  }
  return ctx;
}
