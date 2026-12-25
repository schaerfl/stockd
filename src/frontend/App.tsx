import { Routes, Route, Navigate, useLocation } from 'react-router';
import { lazy, Suspense, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from './lib/api';
import { useAuth } from './hooks/useAuth';
import { useWebSocket } from './hooks/useWebSocket';
import Home from './pages/Home';
import Login from './pages/Login';
import PageTransition from './components/PageTransition';
import ChangelogModal from './components/ChangelogModal';
import { UndoProvider } from './components/UndoToast';
import { useDarkMode } from './hooks/useDarkMode';
import { BasketShopping } from './lib/ui-icons';

// Route-based code splitting: only the start routes (Login, Home) stay in the
// main bundle; every other page loads on demand.
const ListDetail = lazy(() => import('./pages/ListDetail'));
const NewList = lazy(() => import('./pages/NewList'));
const EditList = lazy(() => import('./pages/EditList'));
const AddItem = lazy(() => import('./pages/AddItem'));
const Family = lazy(() => import('./pages/Family'));
const SearchPage = lazy(() => import('./pages/Search'));
const Account = lazy(() => import('./pages/Account'));
const Stock = lazy(() => import('./pages/Stock'));
const Templates = lazy(() => import('./pages/Templates'));
const TemplateDetail = lazy(() => import('./pages/TemplateDetail'));
const Receipt = lazy(() => import('./pages/Receipt'));
const RecipeImport = lazy(() => import('./pages/RecipeImport'));
const CategorySetup = lazy(() => import('./pages/CategorySetup'));
const Register = lazy(() => import('./pages/Register'));
const Setup = lazy(() => import('./pages/Setup'));
const TwoFactorChallenge = lazy(() => import('./pages/TwoFactorChallenge'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const InviteLanding = lazy(() => import('./pages/InviteLanding'));

// Shared loading state (auth check + lazy route fallback)
function LoadingScreen() {
  return (
    <div className="flex h-lvh items-center justify-center bg-[var(--color-warm-50)]">
      <span className="auth-mark"><BasketShopping size={28} /></span>
    </div>
  );
}

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) {
    return <LoadingScreen />;
  }
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  // Apply dark mode at root level so it respects system preference immediately
  useDarkMode();

  return (
    <Suspense fallback={<LoadingScreen />}>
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
    </Suspense>
  );
}

function AppShell() {
  useWebSocket();
  const location = useLocation();
  const { user } = useAuth();
  const qc = useQueryClient();

  // Warm tab caches so cross-tab navigation has content ready and the slide
  // animation lands on populated screens (otherwise tabs visited for the first
  // time appear to "just load" without an animation). The full item catalogue
  // (searchItems) is deliberately not prefetched — it only loads on Stock/Search.
  useEffect(() => {
    if (!user?.household_id) return;
    qc.prefetchQuery({ queryKey: ['categories'], queryFn: api.getCategories });
    qc.prefetchQuery({ queryKey: ['stores'], queryFn: api.getStores });
    qc.prefetchQuery({ queryKey: ['stock'], queryFn: api.getStock });
  }, [user?.household_id, qc]);

  // No household yet — show setup (not a route, this is a gate)
  if (user && !user.household_id) {
    return <Setup />;
  }

  // Everything else is route-based — no conditional loading screens
  return (
    <UndoProvider>
      <PageTransition>
        <Suspense fallback={<LoadingScreen />}>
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
            <Route path="/recipe" element={<RecipeImport />} />
            <Route path="/account" element={<Account />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </PageTransition>
      {/* Not over the onboarding steps; it appears once they are done. */}
      {!location.pathname.startsWith('/setup') && <ChangelogModal />}
    </UndoProvider>
  );
}
