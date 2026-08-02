import { useNavigate, useLocation } from 'react-router';
import { List, Package, Users, User, Warehouse } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

export default function TabBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();

  const tabs = [
    { path: '/', icon: List, label: t('tabBar.lists') },
    { path: '/search', icon: Package, label: t('tabBar.items') },
    { path: '/stock', icon: Warehouse, label: t('tabBar.stock') },
    { path: '/family', icon: Users, label: t('tabBar.family') },
    { path: '/account', icon: User, label: t('tabBar.account') },
  ];

  function isActive(path: string) {
    if (path === '/') return location.pathname === '/' || location.pathname.startsWith('/lists');
    return location.pathname.startsWith(path);
  }

  return (
    <nav className="tab-bar no-select flex items-stretch">
      {tabs.map((tab) => {
        const active = isActive(tab.path);
        return (
          <button key={tab.path} onClick={() => navigate(tab.path, { viewTransition: true })}
            className="relative flex flex-col items-center justify-center gap-[3px] flex-1 pt-2.5 pb-2 bg-transparent border-none cursor-pointer transition-transform active:scale-[0.92]">
            {/* Pill wraps the icon so icon+label centre as one group */}
            <span className={active ? 'tab-pill' : 'flex items-center justify-center w-12 h-8'}>
              <tab.icon size={20} strokeWidth={active ? 2.1 : 1.7}
                className={active ? 'text-forest-500' : 'text-muted'} />
            </span>
            <span className={`text-[10px] leading-none ${active ? 'text-forest-500 font-bold' : 'text-muted font-medium'}`}>
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
