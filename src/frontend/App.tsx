import { Routes, Route, Navigate } from 'react-router';
import { useAuth } from './hooks/useAuth';
import { useWebSocket } from './hooks/useWebSocket';
import Home from './pages/Home';
import ListDetail from './pages/ListDetail';
import NewList from './pages/NewList';
import EditList from './pages/EditList';
import AddItem from './pages/AddItem';
import Family from './pages/Family';
import SearchPage from './pages/Search';
import Account from './pages/Account';
import Stock from './pages/Stock';
import Templates from './pages/Templates';
import TemplateDetail from './pages/TemplateDetail';
import Receipt from './pages/Receipt';
import CategorySetup from './pages/CategorySetup';
import Login from './pages/Login';
import Register from './pages/Register';
import Setup from './pages/Setup';
import TwoFactorChallenge from './pages/TwoFactorChallenge';
import InviteLanding from './pages/InviteLanding';
import PageTransition from './components/PageTransition';
import { useDarkMode } from './hooks/useDarkMode';
import { useQuery } from '@tanstack/react-query';
import { api } from './lib/api';

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="flex flex-col h-dvh bg-warm-50">
        <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
          <h1 className="text-xl font-bold text-white">Stockd</h1>
        </div>
      </div>
    );
  }
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  // Apply dark mode at root level so it respects system preference immediately
  useDarkMode();

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/2fa" element={<TwoFactorChallenge />} />
      <Route path="/invite/:token" element={<InviteLanding />} />
      <Route path="/*" element={
        <AuthGuard>
          <AppShell />
        </AuthGuard>
      } />
    </Routes>
  );
}

function AppShell() {
  useWebSocket();
  const { user } = useAuth();

  // If no household, show setup
  if (user && !user.household_id) {
    return <Setup />;
  }

  // Check if household has categories set up
  const { data: categories, isLoading: categoriesLoading } = useQuery({
    queryKey: ['categories'],
    queryFn: api.getCategories,
    enabled: !!user?.household_id,
  });

  if (categoriesLoading || !categories) {
    // Match CategorySetup's visual structure so the transition is seamless
    return (
      <div className="flex flex-col h-dvh bg-warm-50">
        <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
          <h1 className="text-xl font-bold text-white">Stockd</h1>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <div className="text-muted text-sm">Loading…</div>
        </div>
      </div>
    );
  }

  if (categories.length === 0) {
    return <CategorySetup />;
  }

  return (
    <PageTransition>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/lists/:id" element={<ListDetail />} />
        <Route path="/lists/:id/edit" element={<EditList />} />
        <Route path="/lists/new" element={<NewList />} />
        <Route path="/lists/:id/items/new" element={<AddItem />} />
        <Route path="/family" element={<Family />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/stock" element={<Stock />} />
        <Route path="/templates" element={<Templates />} />
        <Route path="/templates/:id" element={<TemplateDetail />} />
        <Route path="/receipt" element={<Receipt />} />
        <Route path="/account" element={<Account />} />
        <Route path="/setup/categories" element={<CategorySetup />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PageTransition>
  );
}
