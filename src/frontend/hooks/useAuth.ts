import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { CURRENT_VERSION } from '../changelog';
import { CHANGELOG_SEEN_KEY } from '../lib/changelog';

export function useAuth() {
  const qc = useQueryClient();
  const { data: user, isLoading, error } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: api.me,
    retry: false,
  });

  const loginMutation = useMutation({
    mutationFn: (data: { email: string; password: string }) => api.login(data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['auth'] }),
  });

  const registerMutation = useMutation({
    mutationFn: (data: { username: string; email: string; password: string }) => api.register(data),
    // A brand-new account has nothing to compare against: skip "what's new"
    // for the current release instead of showing it over onboarding.
    onSuccess: () => localStorage.setItem(CHANGELOG_SEEN_KEY, CURRENT_VERSION),
  });

  const logoutMutation = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      qc.clear();
      window.location.href = '/login';
    },
  });

  return {
    user: user ?? null,
    isLoading,
    isAuthenticated: !!user && !error,
    login: loginMutation,
    register: registerMutation,
    logout: logoutMutation,
  };
}
