import { Routes, Route, Navigate } from 'react-router';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from './lib/api';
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
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import InviteLanding from './pages/InviteLanding';
import PageTransition from './components/PageTransition';
import { useDarkMode } from './hooks/useDarkMode';

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="flex flex-col h-lvh bg-warm-50">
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
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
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
  const qc = useQueryClient();

  // Warm tab caches so cross-tab navigation has content ready and the slide
  // animation lands on populated screens (otherwise tabs visited for the first
  // time appear to "just load" without an animation).
  useEffect(() => {
    if (!user?.household_id) return;
    qc.prefetchQuery({ queryKey: ['categories'], queryFn: api.getCategories });
    qc.prefetchQuery({ queryKey: ['stores'], queryFn: api.getStores });
    qc.prefetchQuery({ queryKey: ['searchItems', ''], queryFn: () => api.searchItems({}) });
    qc.prefetchQuery({ queryKey: ['stock'], queryFn: api.getStock });
  }, [user?.household_id, qc]);

  // No household yet — show setup (not a route, this is a gate)
  if (user && !user.household_id) {
    return <Setup />;
  }

  // Everything else is route-based — no conditional loading screens
  return (
    <PageTransition>
      <Routes>
        <Route path="/setup/categories" element={<CategorySetup />} />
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
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PageTransition>
  );
}
