import { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { UnorderedList, Box, Vault3, Users, User, type IconComponent } from '../lib/ui-icons';
import { useI18n } from '../i18n/I18nContext';

// Each screen mounts its own TabBar, so the active tab is remembered across
// mounts: a fresh bar first renders the previous tab as active and then moves
// to the current one, which lets the pill animate from where it was.
let lastActive: string | null = null;

function activeTab(pathname: string): string | null {
  if (pathname === '/' || pathname.startsWith('/lists')) return '/';
  for (const p of ['/search', '/stock', '/family', '/account']) if (pathname.startsWith(p)) return p;
  return null;
}

export default function TabBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const current = activeTab(location.pathname);
  const [shown, setShown] = useState<string | null>(() => lastActive ?? current);

  useEffect(() => {
    lastActive = current;
    if (shown === current) return;
    // Two frames: the first paints the previous state, the second starts the
    // transition towards the current tab.
    let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => setShown(current)); });
    return () => cancelAnimationFrame(raf);
  }, [current, shown]);

  const tabs: { path: string; icon: IconComponent; label: string }[] = [
    { path: '/', icon: UnorderedList, label: t('tabBar.lists') },
    { path: '/search', icon: Box, label: t('tabBar.items') },
    { path: '/stock', icon: Vault3, label: t('tabBar.stock') },
    { path: '/family', icon: Users, label: t('tabBar.family') },
    { path: '/account', icon: User, label: t('tabBar.account') },
  ];

  return (
    <nav className="tab-bar no-select">
      {tabs.map((tab) => {
        const on = shown === tab.path;
        const Icon = tab.icon;
        return (
          <button key={tab.path} onClick={() => navigate(tab.path, { viewTransition: true })}
            className={`tab-item ${on ? 'on' : ''}`}
            aria-label={tab.label} aria-current={current === tab.path ? 'page' : undefined}>
            <Icon size={19} weight={on ? 'fill' : 'regular'} className="shrink-0" />
            <span className="tab-label" aria-hidden="true"><span>{tab.label}</span></span>
          </button>
        );
      })}
    </nav>
  );
}
