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
    <nav className="no-select flex items-start justify-around pt-2.5 pb-6 border-t border-forest-500/10 bg-warm-50/97"
      style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
      {tabs.map((tab) => {
        const active = isActive(tab.path);
        return (
          <button key={tab.path} onClick={() => navigate(tab.path)}
            className="flex flex-col items-center gap-1 min-w-[50px] bg-transparent border-none cursor-pointer">
            <tab.icon size={22} strokeWidth={2}
              className={active ? 'text-forest-500' : 'text-forest-200'} />
            <span className={`text-[10px] font-bold ${active ? 'text-forest-500' : 'text-forest-200'}`}>
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
