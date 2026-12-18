import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';
import {
  Bell,
  ChartNoAxesColumn,
  Database,
  Headphones,
  LayoutGrid,
  Menu,
  Plus,
  Settings,
  X,
  LogOut,
  History,
  Inbox as InboxIcon,
  ChevronRight,
} from 'lucide-react';
import { StoreProvider, useStore } from './store';
import { ProjectPublication } from './components/ProjectPublication';
import { Avatar, Badge, Brand, Button } from './ui';
import { Auth, Landing } from './pages/Auth';
import { Dashboard, Overview, ProjectForm } from './pages/Projects';
import { Materials, Processing } from './pages/Materials';
import { Testing, AutoCheck } from './pages/Testing';
import { WidgetPage, WidgetDemo } from './pages/Widget';
import { Statistics, Inbox, Partner } from './pages/Account';
import { AccountSettings } from './pages/AccountSettings';
import { PackageOperator, Tokens, useBalance } from './pages/Tokens';
import { Audit } from './pages/Audit';
import { VisitorWidget } from './pages/VisitorWidget';
import { ContactRequests } from './pages/ContactRequests';
import { SupportOperator } from './pages/SupportOperator';
import { Support } from './pages/Support';
import { AuthProvider, useSession } from './auth/AuthProvider';
import { authErrorMessage } from './auth/api';
import { ApiError } from './api';
import { cabinetError } from './api/cabinet';
import { packagesApi } from './api/packages';
import type { Balance } from './api/packages';
import { projectErrorMessage } from './api/agents';
import { isLiveCabinet } from './features';
const nav = [
  { to: '/app', label: 'Проекты', icon: LayoutGrid, end: true },
  { to: '/app/statistics', label: 'Общая статистика', icon: ChartNoAxesColumn },
  { to: '/app/tokens', label: 'Обращения', icon: Database },
  { to: '/app/contact-requests', label: 'Заявки на связь', icon: InboxIcon },
  { to: '/app/support', label: 'Поддержка', icon: Headphones },
];
function Shell() {
  const { user } = useSession();
  return <Cabinet key={JSON.stringify([user?.id, user?.accountId, user?.role])} />;
}

function Cabinet() {
  const { db, toast, projectsStatus } = useStore();
  const { logout, user, status } = useSession();
  const [menu, setMenu] = useState(false);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 760px)').matches);
  const sidebar = useRef<HTMLElement>(null);
  const [create, setCreate] = useState(false);
  const [profile, setProfile] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const location = useLocation();
  const [balance, setBalance] = useState<Balance | null>(null);
  const [balanceError, setBalanceError] = useState('');
  const [balanceVersion, setBalanceVersion] = useState(0);
  const canManage = user?.role === 'owner' || user?.role === 'admin';
  useEffect(() => {
    const query = matchMedia('(max-width: 760px)');
    const change = () => {
      setMobile(query.matches);
      if (!query.matches) setMenu(false);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    if (!mobile || !menu) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const targets = () =>
      Array.from(
        sidebar.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled])') ?? [],
      );
    targets()[0]?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenu(false);
      }
      if (event.key !== 'Tab') return;
      const items = targets();
      const first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', keyboard);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', keyboard);
      previous?.focus();
    };
  }, [menu, mobile]);
  useEffect(() => {
    if (status !== 'authenticated' || !canManage) return;
    const controller = new AbortController();
    void packagesApi
      .balance(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.account_id !== user?.accountId)
          throw new ApiError(502, 'Сервер вернул баланс другой компании.');
        setBalance(result);
        setBalanceError('');
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setBalance(null);
        setBalanceError(cabinetError(error));
      });
    return () => controller.abort();
  }, [balanceVersion, status, canManage, user?.accountId, location.pathname]);
  const refresh = useCallback(() => setBalanceVersion((value) => value + 1), []);
  if (!db.user)
    return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  return (
    <div className="app-shell">
      <aside
        ref={sidebar}
        inert={mobile && !menu}
        className={`sidebar ${menu ? 'sidebar--open' : ''}`}
      >
        <div className="layout-row layout-row--between">
          <Link to="/app" onClick={() => setMenu(false)}>
            <Brand />
          </Link>
          <button
            className="icon-button visibility visibility--mobile"
            aria-label="Закрыть меню"
            onClick={() => setMenu(false)}
          >
            <X />
          </button>
        </div>
        <nav>
          {[
            ...nav.filter((item) => !isLiveCabinet || item.to !== '/app/statistics'),
            ...(user?.role === 'owner' || (user?.role === 'admin' && user.auditRead)
              ? [{ to: '/app/audit', label: 'Журнал действий', icon: History }]
              : []),
          ].map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              onClick={() => setMenu(false)}
              className={({ isActive }) =>
                `sidebar__link ${isActive || (n.end && location.pathname.includes('/projects')) ? 'sidebar__link--active' : ''}`
              }
            >
              <n.icon size={21} />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar__bottom">
          <NavLink
            to="/app/settings"
            onClick={() => setMenu(false)}
            className={({ isActive }) => `sidebar__link ${isActive ? 'sidebar__link--active' : ''}`}
          >
            <Settings size={21} />
            Настройки
          </NavLink>
          <button className="sidebar__profile" onClick={() => setProfile(!profile)}>
            <Avatar
              name={db.user.name}
              src={db.user.avatar ?? '/profile-avatar.png'}
              className="avatar--dark"
            />
            <span>{db.user.name}</span>
            <ChevronRight size={19} />
          </button>
          {profile && (
            <Button
              variant="secondary"
              disabled={loggingOut}
              onClick={async () => {
                setLoggingOut(true);
                try {
                  await logout();
                } catch (failure) {
                  toast(authErrorMessage(failure));
                } finally {
                  setLoggingOut(false);
                }
              }}
            >
              <LogOut size={17} />
              Выйти
            </Button>
          )}
        </div>
      </aside>
      {menu && (
        <button
          className="sidebar__backdrop"
          aria-label="Закрыть меню"
          onClick={() => setMenu(false)}
        />
      )}
      <main className="workspace">
        <header className="topbar">
          <div className="layout-row">
            <button
              className="icon-button visibility visibility--mobile"
              aria-label="Открыть меню"
              onClick={() => setMenu(true)}
            >
              <Menu />
            </button>
            <span className="topbar__breadcrumb">
              {location.pathname.includes('/projects/')
                ? 'Проекты'
                : location.pathname === '/app/settings'
                  ? 'Настройки аккаунта'
                  : location.pathname === '/app/tokens'
                    ? 'Обращения'
                    : location.pathname === '/app/audit'
                      ? 'Журнал действий'
                      : nav.find((n) => n.to === location.pathname)?.label || 'Главная'}
            </span>
          </div>
          <div className="topbar__actions">
            <Link
              className="icon-button"
              aria-label={
                isLiveCabinet ? 'Открыть заявки на связь' : 'Уведомления — вопросы без ответа'
              }
              to={isLiveCabinet ? '/app/contact-requests' : '/app/inbox'}
            >
              <Bell size={20} />
            </Link>
            <Link className="topbar__balance" to="/app/tokens" aria-label="Баланс обращений">
              <Database size={19} />
              {balance?.remaining_requests.toLocaleString('ru-RU') ?? '—'}
              <ChevronRight size={16} />
            </Link>
            <Link
              to="/app/settings"
              className="icon-button topbar__avatar"
              aria-label="Настройки аккаунта"
            >
              <Avatar
                name={db.user.name}
                src={db.user.avatar ?? '/profile-avatar.png'}
                className="avatar--dark"
              />
            </Link>
            <Button
              variant="dark"
              className="topbar__create-project"
              aria-label="Создать проект"
              disabled={projectsStatus !== 'ready'}
              onClick={() => setCreate(true)}
            >
              <Plus size={16} />
              <span>Создать проект</span>
            </Button>
          </div>
        </header>
        <Outlet context={{ balance, balanceError, refresh, canManage }} />
      </main>
      {create && <ProjectForm onClose={() => setCreate(false)} />}
    </div>
  );
}
export function ProjectLayout() {
  const balance = useBalance();
  const { db, remoteProjects, projectsStatus, loadProject } = useStore();
  const { id } = useParams();
  const project = db.projects.find((p) => p.id === id);
  const loc = useLocation();
  const [attempt, setAttempt] = useState(0);
  const [detail, setDetail] = useState({ id: '', loading: true, error: '', missing: false });
  useEffect(() => {
    if (!remoteProjects || !id || projectsStatus === 'loading') return;
    let current = true;
    setDetail({ id, loading: true, error: '', missing: false });
    void loadProject(id)
      .then(() => {
        if (current) setDetail({ id, loading: false, error: '', missing: false });
      })
      .catch((error) => {
        if (current)
          setDetail({
            id,
            loading: false,
            error: projectErrorMessage(error),
            missing: error instanceof ApiError && error.status === 404,
          });
      });
    return () => {
      current = false;
    };
  }, [id, remoteProjects, projectsStatus, loadProject, attempt]);
  if (remoteProjects && (projectsStatus === 'loading' || detail.id !== id || detail.loading)) {
    return (
      <div className="empty">
        <h1>Загружаем проект</h1>
        <p role="status">Подождите немного…</p>
      </div>
    );
  }
  if (remoteProjects && detail.error)
    return (
      <div className="empty">
        <h1>{detail.missing ? 'Проект не найден' : 'Не удалось загрузить проект'}</h1>
        <p role="alert">{detail.error}</p>
        {!detail.missing && (
          <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
            Повторить загрузку
          </Button>
        )}
        <Link to="/app">Вернуться к проектам</Link>
      </div>
    );
  if (!project)
    return (
      <div className="empty">
        <h1>Проект не найден</h1>
        <Link to="/app">Вернуться к проектам</Link>
      </div>
    );
  const base = `/app/projects/${id}`;
  const setup = !project.active;
  return (
    <>
      <div className="project-identity">
        <Avatar name={project.name} />
        <div>
          <h2>{project.name}</h2>
          <span className="text text--muted text--small">
            {project.url || 'Сайт ещё не указан'}
          </span>
        </div>
        <Badge good={project.active}>{project.active ? 'Активен' : 'Настройка проекта'}</Badge>
      </div>
      <nav className="project-tabs">
        {[
          ['', 'Обзор'],
          ['/materials', 'База и проверка'],
          ['/widget', 'Виджет и подключение'],
          ['/analytics', 'Аналитика'],
        ]
          .filter(([path]) => !isLiveCabinet || path !== '/analytics')
          .map(([path, label]) => (
            <NavLink
              key={path}
              end={!path}
              to={base + path}
              className={({ isActive }) =>
                isActive ||
                (path === '/materials' && /test|processing|sources|auto-check/.test(loc.pathname))
                  ? 'project-tabs__link project-tabs__link--active'
                  : 'project-tabs__link'
              }
            >
              {label}
            </NavLink>
          ))}
      </nav>
      {isLiveCabinet && <ProjectPublication key={id} id={id!} />}
      {setup && (
        <div className="steps">
          <span className="text text--muted text--small">Настройка проекта</span>
          {['Материалы', 'Проверка', 'Виджет'].map((s, i) => (
            <Link key={s} to={base + ['/materials', '/test', '/widget'][i]}>
              <b
                className={`steps__number ${loc.pathname.includes(['/materials', '/test', '/widget'][i]) ? 'steps__number--selected' : ''}`}
              >
                {i + 1}
              </b>
              {s}
            </Link>
          ))}
        </div>
      )}
      <Outlet context={balance} />
    </>
  );
}
export function App() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <AuthProvider
      enabled={pathname.startsWith('/app') || pathname === '/login' || pathname === '/register'}
    >
      <StoreProvider>
        <SessionBoundary
          enabled={pathname.startsWith('/app') || pathname === '/login' || pathname === '/register'}
        >
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Auth key="login" />} />
            <Route path="/register" element={<Auth key="register" register />} />
            <Route path="/widget-demo/:id" element={<WidgetDemo />} />
            <Route path="/widget/:id" element={<VisitorWidget />} />
            <Route path="/app" element={<Shell />}>
              <Route index element={<Dashboard />} />
              <Route path="statistics" element={<Statistics />} />
              <Route path="inbox" element={<Inbox />} />
              <Route path="tokens" element={<Tokens />} />
              <Route path="platform/package-requests" element={<PackageOperator />} />
              <Route path="support" element={<Support />} />
              <Route path="platform/support" element={<SupportOperator />} />
              <Route path="contact-requests" element={<ContactRequests />} />
              <Route path="settings" element={<AccountSettings />} />
              <Route path="audit" element={<Audit />} />
              <Route path="partner" element={<Partner />} />
              <Route path="projects/:id" element={<ProjectLayout />}>
                <Route index element={<Overview />} />
                <Route path="materials" element={<Materials />} />
                <Route path="sources" element={<Materials adding />} />
                <Route path="processing" element={<Processing />} />
                <Route path="test" element={<Testing />} />
                <Route path="auto-check" element={<AutoCheck />} />
                <Route path="widget" element={<WidgetPage />} />
                <Route path="analytics" element={<Statistics project />} />
              </Route>
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </SessionBoundary>
      </StoreProvider>
    </AuthProvider>
  );
}
function SessionBoundary({ children, enabled }: { children: React.ReactNode; enabled: boolean }) {
  const { status, error, retry } = useSession();
  if (!enabled || (status !== 'loading' && status !== 'error')) return children;
  return (
    <div className="session-screen">
      <Brand />
      {status === 'loading' ? (
        <p role="status">Проверяем сессию…</p>
      ) : (
        <>
          <h1>Не удалось проверить вход</h1>
          <p role="alert">{error}</p>
          <Button onClick={retry}>Повторить</Button>
        </>
      )}
    </div>
  );
}
function NotFound() {
  return (
    <div className="empty">
      <h1>Страница не найдена</h1>
      <Link to="/app">Перейти к проектам</Link>
    </div>
  );
}
