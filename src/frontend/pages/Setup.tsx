import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';

export default function Setup() {
  const [mode, setMode] = useState<'choice' | 'create' | 'join'>('choice');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const qc = useQueryClient();

  const createMutation = useMutation({
    mutationFn: () => api.createHousehold(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['auth'] }),
    onError: (err: any) => setError(err.error || 'Failed'),
  });

  const joinMutation = useMutation({
    mutationFn: () => api.joinHousehold(code),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['auth'] }),
    onError: (err: any) => setError(err.error || 'Failed'),
  });

  if (mode === 'choice') {
    return (
      <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-3xl font-bold text-forest-500 mb-2">Welcome to Stockd</h1>
          <p className="text-muted text-sm mb-10">Set up your household to start shopping together</p>
          <button onClick={() => setMode('create')}
            className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mb-3">
            Create Household
          </button>
          <button onClick={() => setMode('join')}
            className="w-full p-4 rounded-xl bg-white border border-forest-500/15 text-forest-500 font-bold text-base">
            Join with Invite Code
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-warm-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <button onClick={() => { setMode('choice'); setError(''); }} className="text-forest-500 font-semibold text-sm mb-6">← Back</button>
        <h2 className="text-2xl font-bold text-forest-500 mb-6">
          {mode === 'create' ? 'Create Household' : 'Join Household'}
        </h2>
        {error && <div className="text-red-600 text-sm bg-red-50 p-3 rounded-xl mb-3">{error}</div>}
        {mode === 'create' ? (
          <form onSubmit={(e) => { e.preventDefault(); createMutation.mutate(); }} className="flex flex-col gap-3">
            <input type="text" placeholder="Household name" value={name} onChange={(e) => setName(e.target.value)}
              className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none" required />
            <button type="submit" disabled={createMutation.isPending}
              className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
              {createMutation.isPending ? 'Creating...' : 'Create'}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); joinMutation.mutate(); }} className="flex flex-col gap-3">
            <input type="text" placeholder="Invite code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
              maxLength={8} className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none text-center font-mono text-xl tracking-widest" required />
            <button type="submit" disabled={joinMutation.isPending}
              className="w-full p-4 rounded-xl bg-forest-500 text-white font-bold text-base mt-2 disabled:opacity-50">
              {joinMutation.isPending ? 'Joining...' : 'Join'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
