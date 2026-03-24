import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search as SearchIcon } from 'lucide-react';
import { api } from '../lib/api';
import TabBar from '../components/TabBar';

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const { data: results = [] } = useQuery({
    queryKey: ['history', query],
    queryFn: () => api.getHistory(query),
    enabled: query.length > 0,
  });
  const { data: recent = [] } = useQuery({
    queryKey: ['history'],
    queryFn: () => api.getHistory(),
  });

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pt-3 pb-4">
        <h1 className="text-xl font-bold text-white mb-2.5">Search</h1>
        <div className="flex items-center gap-2 bg-white/10 rounded-xl px-3.5 py-2.5">
          <SearchIcon size={14} className="text-white/40" />
          <input type="text" placeholder="Items, lists..." value={query} onChange={(e) => setQuery(e.target.value)}
            className="bg-transparent text-[15px] text-white placeholder:text-white/35 outline-none flex-1" />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-1 pb-3">
        {/* Search results or recent */}
        {query.length > 0 && results.length > 0 ? (
          <>
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-3 mb-2">Results</p>
            <div className="bg-white rounded-2xl border border-forest-500/7 px-3.5 py-0.5">
              {results.map((item, i) => (
                <div key={item.id}
                  className={`flex items-center gap-3 py-2.5 ${i < results.length - 1 ? 'border-b border-forest-500/7' : ''}`}>
                  <div className="w-9 h-9 rounded-lg bg-forest-50 flex items-center justify-center text-base">
                    {item.category_emoji || '🛒'}
                  </div>
                  <span className="flex-1 text-[15px] text-forest-500 font-medium">{item.name}</span>
                  <span className="text-xs text-muted">{item.bought_count}x bought</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            {/* Recent */}
            {recent.length > 0 && (
              <>
                <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-3 mb-2">Recent</p>
                <div className="bg-white rounded-2xl border border-forest-500/7 px-3.5 py-0.5">
                  {recent.slice(0, 3).map((item, i) => (
                    <div key={item.id}
                      className={`flex items-center gap-3 py-2.5 ${i < 2 ? 'border-b border-forest-500/7' : ''}`}>
                      <div className="w-9 h-9 rounded-lg bg-forest-50 flex items-center justify-center text-base">
                        {item.category_emoji || '🛒'}
                      </div>
                      <span className="flex-1 text-[15px] text-forest-500 font-medium">{item.name}</span>
                      <span className="text-xs text-muted">{item.bought_count} lists</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* Categories */}
            <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">Categories</p>
            <div className="grid grid-cols-2 gap-2">
              {categories.map((cat) => (
                <div key={cat.id} onClick={() => setQuery(cat.name)}
                  className="bg-white rounded-2xl border border-forest-500/7 p-3.5 text-center cursor-pointer active:scale-95 transition-transform">
                  <div className="text-2xl mb-1">{cat.emoji}</div>
                  <div className="text-[13px] font-semibold text-forest-500">{cat.name}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <TabBar />
    </div>
  );
}
