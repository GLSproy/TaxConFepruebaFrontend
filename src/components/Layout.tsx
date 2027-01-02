import { type ReactNode, useState } from "react";
import { useApiHealth } from "../api/monitoring";
import { useAppAuth } from "../auth/AuthBridge";
import {
  BrandMarkIcon,
  CalendarIcon,
  ChatIcon,
  CheckShieldIcon,
  GuideIcon,
  LibraryIcon,
  LogoutIcon,
  MenuIcon,
  MoonIcon,
  SunIcon
} from "./Icons";
import { useTheme } from "../theme/ThemeContext";

export type ActiveTab = "documents" | "consultations" | "curation" | "calendar" | "manual";

interface LayoutProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  children: ReactNode;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "TC";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

const ROLE_LABELS = {
  superadmin: "Superadmin",
  supervisor: "Supervisor",
  ingesta: "Ingesta de Datos",
  contador: "Contador"
} as const;

const HEALTH_LABELS = {
  unknown: "Asistente Tributario · Verificando",
  healthy: "Asistente Tributario · En línea",
  warming: "Asistente Tributario · Despertando backend",
  down: "Asistente Tributario · Backend no disponible"
} as const;

export function Layout({ activeTab, onSelectTab, children }: LayoutProps) {
  const { user, logout, sessionNotice, retrySession } = useAppAuth();
  const apiHealth = useApiHealth();
  const { theme, toggleTheme } = useTheme();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const canManageLibrary = user?.role === "superadmin" || user?.role === "ingesta";
  const canReviewCuration =
    user?.role === "superadmin" || user?.role === "supervisor" || user?.role === "ingesta";

  function selectAndClose(tab: ActiveTab) {
    onSelectTab(tab);
    setDrawerOpen(false);
  }

  return (
    <div className="workspace-shell">
      <header className="mobile-appbar">
        <button
          type="button"
          className="icon-btn"
          onClick={() => setDrawerOpen((prev) => !prev)}
          aria-label="Abrir navegación"
        >
          <MenuIcon size={20} />
        </button>
        <div className="mobile-brand">
          <BrandMarkIcon size={32} />
          <strong>Tax Con Fe</strong>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Modo claro" : "Modo oscuro"}
        >
          {theme === "dark" ? <SunIcon size={18} /> : <MoonIcon size={18} />}
        </button>
      </header>

      {drawerOpen && (
        <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
      )}

      <aside className={`sidebar ${drawerOpen ? "open" : ""}`}>
        <div>
          <div className="sidebar-brand">
            <div className="brand-mark">
              <BrandMarkIcon size={42} />
              <div>
                <h1 className="brand-title">Tax Con Fe</h1>
                <p className="brand-sub">Estudio Tributario Perú</p>
              </div>
            </div>
            <button
              type="button"
              className="theme-toggle-sidebar"
              onClick={toggleTheme}
              title={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
              aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
            >
              {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            </button>
          </div>

          <p className="nav-section-label">Espacio de Trabajo</p>
          <nav className="sidebar-nav">
            <button
              type="button"
              className={`nav-item ${activeTab === "consultations" ? "active" : ""}`}
              onClick={() => selectAndClose("consultations")}
            >
              <ChatIcon size={18} className="nav-icon" />
              <div className="nav-item-text">
                <span>Consultas Tributarias</span>
                <span className="nav-desc">FV 621, FV 617 y respaldo legal</span>
              </div>
            </button>
            {canManageLibrary && (
              <button
                type="button"
                className={`nav-item ${activeTab === "documents" ? "active" : ""}`}
                onClick={() => selectAndClose("documents")}
              >
                <LibraryIcon size={18} className="nav-icon" />
                <div className="nav-item-text">
                  <span>Biblioteca Normativa</span>
                  <span className="nav-desc">7 portales oficiales y carga PDF</span>
                </div>
              </button>
            )}
            {canReviewCuration && (
              <button
                type="button"
                className={`nav-item ${activeTab === "curation" ? "active" : ""}`}
                onClick={() => selectAndClose("curation")}
              >
                <CheckShieldIcon size={18} className="nav-icon" />
                <div className="nav-item-text">
                  <span>Revisión y Aprendizaje</span>
                  <span className="nav-desc">
                    {user?.role === "supervisor"
                      ? "Aprobación definitiva de entrenamiento"
                      : "Validar y corregir criterios"}
                  </span>
                </div>
              </button>
            )}
            <button
              type="button"
              className={`nav-item ${activeTab === "calendar" ? "active" : ""}`}
              onClick={() => selectAndClose("calendar")}
            >
              <CalendarIcon size={18} className="nav-icon" />
              <div className="nav-item-text">
                <span>Calendario Tributario</span>
                <span className="nav-desc">Cronograma SUNAT, vencimientos y recordatorios</span>
              </div>
            </button>
          </nav>

          <p className="nav-section-label" style={{ marginTop: 20 }}>Ayuda</p>
          <nav className="sidebar-nav">
            <button
              type="button"
              className={`nav-item ${activeTab === "manual" ? "active" : ""}`}
              onClick={() => selectAndClose("manual")}
            >
              <GuideIcon size={18} className="nav-icon" />
              <div className="nav-item-text">
                <span>Manual de Usuario</span>
                <span className="nav-desc">Guía paso a paso y bases legales</span>
              </div>
            </button>
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="status-pill" role="status" aria-live="polite">
            <span className={`status-dot ${apiHealth === "warming" ? "is-warming" : apiHealth === "down" ? "is-down" : ""}`} />
            <span>{HEALTH_LABELS[apiHealth]}</span>
          </div>
          {user && (
            <div className="profile-box">
              {user.picture ? (
                <img src={user.picture} alt={user.name} className="profile-avatar-img" />
              ) : (
                <div className="profile-avatar-monogram">{getInitials(user.name)}</div>
              )}
              <div className="profile-meta">
                <strong>{user.name}</strong>
                <span>{ROLE_LABELS[user.role]} · {user.email}</span>
              </div>
              <button
                type="button"
                className="profile-logout-btn"
                onClick={logout}
                title="Cerrar sesión"
                aria-label="Cerrar sesión"
              >
                <LogoutIcon size={16} />
              </button>
            </div>
          )}
        </div>
      </aside>

      <main className="main-viewport">
        {sessionNotice && (
          <div className="session-renewal-banner" role="alert">
            <span>{sessionNotice}</span>
            <button type="button" className="btn btn-primary btn-xs" onClick={retrySession}>
              Renovar sesión
            </button>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
