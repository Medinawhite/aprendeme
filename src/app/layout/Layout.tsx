import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Settings } from 'lucide-react';
import { useCatalog } from '@core/content';
import styles from './Layout.module.css';

const navClass = ({ isActive }: { isActive: boolean }) => [styles.navLink, isActive && styles.active].filter(Boolean).join(' ');

/** Layout común: cabecera (logo, Aprender · Entrevistas · Logros, Ajustes) y contenido (academia-spec §11.1). */
export function Layout() {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const learnActive = pathname === '/' || pathname.startsWith('/u/');
  const first = useRef(true);
  const hasInterviews = useCatalog().units.some((u) => u.stats.interviews > 0);

  // Al navegar: arriba del todo y foco en el contenido (lectores de pantalla). No en la carga inicial.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <>
      <a className={styles.skip} href="#contenido" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>
        Saltar al contenido
      </a>
      <header className={styles.header}>
        <Link to="/" className={styles.logo} aria-label="aprendeme, inicio">
          <span className={styles.logoMark} aria-hidden="true">
            &gt;_
          </span>
          <span aria-hidden="true">aprendeme</span>
        </Link>
        <nav className={styles.nav} aria-label="Principal">
          <ul className={styles.navList}>
            <li>
              <NavLink to="/" className={() => navClass({ isActive: learnActive })} aria-current={learnActive ? 'page' : undefined}>
                Aprender
              </NavLink>
            </li>
            {hasInterviews && (
              <li>
                <NavLink to="/entrevistas" className={navClass}>
                  Entrevistas
                </NavLink>
              </li>
            )}
            <li>
              <NavLink to="/logros" className={navClass}>
                Logros
              </NavLink>
            </li>
          </ul>
        </nav>
        <NavLink to="/ajustes" className={({ isActive }) => [styles.settings, isActive && styles.active].filter(Boolean).join(' ')}>
          <Settings aria-hidden="true" size={20} />
          <span className={styles.settingsLabel}>Ajustes</span>
        </NavLink>
      </header>
      <main id="contenido" ref={main} tabIndex={-1} className={styles.main}>
        <Outlet />
      </main>
    </>
  );
}
