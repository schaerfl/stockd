import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';

export default function AddItem() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [unit, setUnit] = useState('pcs');
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [note, setNote] = useState('');

  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const { data: suggestions = [] } = useQuery({
    queryKey: ['history', name],
    queryFn: () => api.getHistory(name),
    enabled: name.length > 1,
  });

  const addMutation = useMutation({
    mutationFn: () => api.addItem(id!, { name, quantity, unit, category_id: categoryId, note: note || undefined }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['items', id] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      navigate(`/lists/${id}`);
    },
  });

  function useSuggestion(item: { name: string; category_emoji?: string }) {
    setName(item.name);
  }

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      <div className="h-11 flex items-center justify-between px-4 bg-forest-500">
        <button onClick={() => navigate(-1)} className="text-sm font-semibold text-white/70">Cancel</button>
        <span className="text-base font-bold text-white">Add Item</span>
        <button onClick={() => addMutation.mutate()} disabled={!name || addMutation.isPending}
          className="text-sm font-bold text-white/90 disabled:text-white/40">Add</button>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-3 pb-6">
        <input type="text" placeholder="Item name..." value={name} onChange={(e) => setName(e.target.value)}
          className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-lg font-bold text-forest-500 focus:border-forest-500 focus:bg-white outline-none mb-3" autoFocus />

        <div className="grid grid-cols-2 gap-2.5 mb-3">
          <div>
            <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">Qty</label>
            <input type="number" value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} min={1}
              className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-center focus:border-forest-500 focus:bg-white outline-none" />
          </div>
          <div>
            <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1 block">Unit</label>
            <select value={unit} onChange={(e) => setUnit(e.target.value)}
              className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none font-sans">
              {['pcs', 'g', 'kg', 'ml', 'L'].map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
        </div>

        <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">Category</label>
        <div className="flex gap-1.5 flex-wrap mb-3">
          {categories.map((c) => (
            <button key={c.id} onClick={() => setCategoryId(categoryId === c.id ? undefined : c.id)}
              className={`px-3 py-1.5 rounded-full text-[13px] font-semibold border-1.5 transition-all
                ${categoryId === c.id ? 'bg-forest-500 border-forest-500 text-white' : 'bg-white border-forest-500/15 text-forest-500'}`}>
              {c.name}
            </button>
          ))}
        </div>

        <label className="text-[11px] font-bold tracking-wider uppercase text-muted mb-1.5 block">Note</label>
        <textarea placeholder="e.g. bio, no lactose..." value={note} onChange={(e) => setNote(e.target.value)}
          className="w-full p-3 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 text-sm focus:border-forest-500 focus:bg-white outline-none resize-none h-17 mb-3" />

        {/* Suggestions */}
        {suggestions.length > 0 && (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-2 mb-1.5">Suggestions</p>
            <div className="bg-white rounded-2xl border border-forest-500/7 px-3.5 py-0.5">
              {suggestions.slice(0, 3).map((s, i) => (
                <div key={s.id} onClick={() => useSuggestion(s)}
                  className={`flex items-center gap-3 py-2.5 cursor-pointer ${i < 2 ? 'border-b border-forest-500/7' : ''}`}>
                  <div className="w-9 h-9 rounded-lg bg-forest-50 flex items-center justify-center text-base">
                    {s.category_emoji || '🛒'}
                  </div>
                  <span className="flex-1 text-[15px] text-forest-500 font-medium">{s.name}</span>
                  <span className="text-forest-500 text-[13px] font-bold">Use</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
