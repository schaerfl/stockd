import { useNavigate, useLocation } from 'react-router';
import { List, Search, Users, User } from 'lucide-react';

const tabs = [
  { path: '/', icon: List, label: 'Lists' },
  { path: '/search', icon: Search, label: 'Search' },
  { path: '/family', icon: Users, label: 'Family' },
  { path: '/account', icon: User, label: 'Account' },
];

export default function TabBar() {
  const navigate = useNavigate();
  const location = useLocation();

  function isActive(path: string) {
    if (path === '/') return location.pathname === '/' || location.pathname.startsWith('/lists');
    return location.pathname.startsWith(path);
  }

  return (
    <nav className="no-select flex items-start justify-around pt-2.5 pb-6 border-t border-forest-600/10 bg-warm-50/97"
      style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
      {tabs.map((tab) => {
        const active = isActive(tab.path);
        return (
          <button key={tab.path} onClick={() => navigate(tab.path)}
            className="flex flex-col items-center gap-1 min-w-[50px] bg-transparent border-none cursor-pointer">
            <tab.icon size={22} strokeWidth={2}
              className={active ? 'text-forest-600' : 'text-forest-200'} />
            <span className={`text-[10px] font-bold ${active ? 'text-forest-600' : 'text-forest-200'}`}>
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
