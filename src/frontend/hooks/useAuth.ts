import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';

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
