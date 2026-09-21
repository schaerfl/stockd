import { useNavigate, useLocation } from 'react-router';
import {
  UnorderedList, UnorderedListFill, Box, BoxFill, Vault3, Vault3Fill,
  Users, UsersFill, User, UserFill, type IconComponent,
} from '../lib/ui-icons';
import { useI18n } from '../i18n/I18nContext';

export default function TabBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();

  const tabs: { path: string; icon: IconComponent; iconFill: IconComponent; label: string }[] = [
    { path: '/', icon: UnorderedList, iconFill: UnorderedListFill, label: t('tabBar.lists') },
    { path: '/search', icon: Box, iconFill: BoxFill, label: t('tabBar.items') },
    { path: '/stock', icon: Vault3, iconFill: Vault3Fill, label: t('tabBar.stock') },
    { path: '/family', icon: Users, iconFill: UsersFill, label: t('tabBar.family') },
    { path: '/account', icon: User, iconFill: UserFill, label: t('tabBar.account') },
  ];

  function isActive(path: string) {
    if (path === '/') return location.pathname === '/' || location.pathname.startsWith('/lists');
    return location.pathname.startsWith(path);
  }

  return (
    <nav className="tab-bar no-select">
      {tabs.map((tab) => {
        const active = isActive(tab.path);
        // Outline everywhere; the filled variant marks the active tab.
        const Icon = active ? tab.iconFill : tab.icon;
        return active ? (
          <button key={tab.path} onClick={() => navigate(tab.path, { viewTransition: true })}
            className="tab-pill" aria-current="page">
            <Icon size={18} />
            <span>{tab.label}</span>
          </button>
        ) : (
          <button key={tab.path} onClick={() => navigate(tab.path, { viewTransition: true })}
            className="tab-btn" aria-label={tab.label}>
            <Icon size={20} />
          </button>
        );
      })}
    </nav>
  );
}
