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
    <nav className="tab-bar no-select flex items-stretch border-t border-forest-500/10"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {tabs.map((tab) => {
        const active = isActive(tab.path);
        return (
          <button key={tab.path} onClick={() => navigate(tab.path, { viewTransition: true })}
            className="relative flex flex-col items-center justify-center gap-1 flex-1 pt-2.5 pb-1.5 bg-transparent border-none cursor-pointer">
            <tab.icon size={24} strokeWidth={active ? 2.4 : 1.8}
              className={active ? 'text-forest-500' : 'text-forest-200'} />
            <span className={`text-[10px] tracking-wide leading-none ${active ? 'text-forest-500 font-bold' : 'text-forest-200 font-semibold'}`}>
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
