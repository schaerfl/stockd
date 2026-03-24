import { Routes, Route, Navigate } from 'react-router';
import { useAuth } from './hooks/useAuth';
import { useWebSocket } from './hooks/useWebSocket';
import Home from './pages/Home';
import ListDetail from './pages/ListDetail';
import NewList from './pages/NewList';
import AddItem from './pages/AddItem';
import Family from './pages/Family';
import SearchPage from './pages/Search';
import Account from './pages/Account';
import Login from './pages/Login';
import Register from './pages/Register';
import Setup from './pages/Setup';
import TwoFactorChallenge from './pages/TwoFactorChallenge';
import PageTransition from './components/PageTransition';

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen bg-warm-50">
        <div className="text-forest-500 font-bold text-xl">Stockd</div>
      </div>
    );
  }
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/2fa" element={<TwoFactorChallenge />} />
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

  return (
    <PageTransition>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/lists/:id" element={<ListDetail />} />
        <Route path="/lists/new" element={<NewList />} />
        <Route path="/lists/:id/items/new" element={<AddItem />} />
        <Route path="/family" element={<Family />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/account" element={<Account />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PageTransition>
  );
}
