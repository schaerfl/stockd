import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';

const EMOJIS = ['🛒', '🎉', '🥗', '🍕', '🧹', '🏠'];
const STORES = ['Rewe', 'Aldi', 'Lidl', 'Edeka'];

export default function NewList() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('🛒');
  const [store, setStore] = useState<string | undefined>();

  const { data: household } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });

  const createMutation = useMutation({
    mutationFn: () => api.createList({ name, emoji, store }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate('/');
    },
  });

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      {/* Nav */}
      <div className="h-11 flex items-center justify-between px-4 bg-forest-600">
        <button onClick={() => navigate(-1)} className="text-sm font-semibold text-white/70">Cancel</button>
        <span className="text-base font-bold text-white">New List</span>
        <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending}
          className="text-sm font-bold text-white/90 disabled:text-white/40">Create</button>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-3 pb-6">
        <div className="bg-white rounded-2xl border border-forest-600/7 p-3.5 mb-3">
          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">Name</label>
          <input type="text" placeholder="e.g. Weekly Shop" value={name} onChange={(e) => setName(e.target.value)}
            className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-600 focus:border-forest-500 focus:bg-white outline-none mb-3.5" />

          <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">Icon</label>
          <div className="flex gap-1.5 flex-wrap">
            {EMOJIS.map((e) => (
              <button key={e} onClick={() => setEmoji(e)}
                className={`px-3.5 py-1.5 rounded-full text-sm font-semibold border-1.5 transition-all
                  ${emoji === e ? 'bg-forest-600 border-forest-600 text-white' : 'bg-white border-forest-600/15 text-forest-500'}`}>
                {e}
              </button>
            ))}
          </div>
        </div>

        {/* Members */}
        {household?.members && household.members.length > 1 && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">Share with</p>
            {household.members.map((m) => (
              <div key={m.id} className="bg-white rounded-2xl border border-forest-600/7 p-3 mb-1.5 flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-forest-50 flex items-center justify-center text-sm font-bold text-forest-600">
                  {m.username.charAt(0).toUpperCase()}
                </div>
                <span className="flex-1 text-[15px] font-bold text-forest-600">{m.username}</span>
                <div className="w-6 h-6 rounded-full bg-forest-500 flex items-center justify-center">
                  <svg width="11" height="8" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round"><path d="M20 6 9 17l-5-5" /></svg>
                </div>
              </div>
            ))}
          </>
        )}

        {/* Store */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">Store</p>
        <div className="flex gap-1.5 flex-wrap mb-4">
          {STORES.map((s) => (
            <button key={s} onClick={() => setStore(store === s ? undefined : s)}
              className={`px-3.5 py-1.5 rounded-full text-[13px] font-semibold border-1.5 transition-all
                ${store === s ? 'bg-forest-600 border-forest-600 text-white' : 'bg-white border-forest-600/15 text-forest-500'}`}>
              {s}
            </button>
          ))}
        </div>

        <button onClick={() => createMutation.mutate()} disabled={!name || createMutation.isPending}
          className="w-full p-4 rounded-xl bg-forest-600 text-white font-bold text-base disabled:opacity-50">
          {createMutation.isPending ? 'Creating...' : 'Create List'}
        </button>
      </div>
    </div>
  );
}
