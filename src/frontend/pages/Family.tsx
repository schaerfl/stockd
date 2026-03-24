import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Share2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import Avatar from '../components/Avatar';
import TabBar from '../components/TabBar';

export default function Family() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { data: household, isLoading } = useQuery({ queryKey: ['household'], queryFn: api.getHousehold });
  const { data: lists = [] } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });

  if (isLoading) {
    return <div className="flex items-center justify-center h-screen bg-warm-50 text-muted">Loading...</div>;
  }

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      {/* Header */}
      <div className="bg-forest-500 px-4 pt-3 pb-4">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold text-white">Family</h1>
            <p className="text-white/45 text-xs mt-0.5">{household?.name}</p>
          </div>
          <button className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center mt-0.5">
            <Share2 size={15} className="text-white" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 pt-2 pb-3">
        {/* Invite Code */}
        {household?.invite_code && (
          <div className="bg-forest-500 rounded-2xl p-4 mb-3 text-center">
            <p className="text-[11px] font-bold tracking-wider uppercase text-white/45">Invite code</p>
            <p className="text-3xl font-bold text-white font-mono tracking-[9px] my-1.5">{household.invite_code}</p>
            <p className="text-xs text-white/35">Share with family to join Stockd</p>
          </div>
        )}

        {/* Members */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-4 mb-2">
          Members · {household?.members.length ?? 0}
        </p>
        {household?.members.map((m) => (
          <div key={m.id} className="bg-white rounded-2xl border border-forest-500/7 p-3 mb-1.5 flex items-center gap-3">
            <Avatar name={m.username} size={42} />
            <div className="flex-1">
              <div className="text-[15px] font-bold text-forest-500">
                {m.username}{m.id === user?.id ? ' (you)' : ''}
              </div>
              <div className="text-xs text-muted mt-0.5">{m.role === 'admin' ? 'Admin' : 'Member'}</div>
            </div>
            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full
              ${m.role === 'admin' ? 'bg-forest-50 text-forest-500' : 'bg-gray-100 text-gray-500'}`}>
              {m.role === 'admin' ? 'Owner' : 'Member'}
            </span>
          </div>
        ))}

        {/* Shared Lists */}
        <p className="text-[11px] font-bold tracking-wider uppercase text-muted mt-5 mb-2">Shared lists</p>
        {lists.map((list) => (
          <div key={list.id} onClick={() => navigate(`/lists/${list.id}`)}
            className="bg-white rounded-2xl border border-forest-500/7 mb-1.5 cursor-pointer">
            <div className="flex items-center gap-3 p-3.5">
              <div className="w-11 h-11 rounded-xl bg-forest-50 flex items-center justify-center text-xl">{list.emoji}</div>
              <div className="flex-1">
                <div className="text-[15px] font-bold text-forest-500">{list.name}</div>
                <div className="text-xs text-muted mt-0.5">
                  {list.members.length === 1 ? 'Just you' : `All ${list.members.length} members`}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <TabBar />
    </div>
  );
}
