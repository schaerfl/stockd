import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { moveBy, sortByAisle } from '../lib/aisles';
import { translateCategoryName } from '../lib/categoryNames';
import { IconTile } from '../lib/icons';
import { ArrowDown, ArrowUp } from '../lib/ui-icons';
import { useI18n } from '../i18n/I18nContext';
import Modal from './Modal';
import Reorderable from './Reorderable';

type Stores = Awaited<ReturnType<typeof api.getStores>>;

// Puts the categories in the order of one store's aisles. Every move is saved
// at once, for the whole household.
export default function AisleSheet({ storeId, onClose }: { storeId: string; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: stores = [] } = useQuery({ queryKey: ['stores'], queryFn: api.getStores });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const store = stores.find((s) => s.id === storeId);
  // What the user arranged here wins over refetches while the sheet is open.
  const [draft, setDraft] = useState<string[] | null>(null);
  const order = draft ?? store?.category_order ?? null;
  const rows = sortByAisle(categories, order, (c) => c.id);

  const save = useMutation({
    mutationFn: (ids: string[]) => api.setStoreOrder(storeId, ids),
    // One after the other, so that quick taps arrive in order.
    scope: { id: `aisles-${storeId}` },
    onMutate: async (ids) => {
      setDraft(ids);
      await qc.cancelQueries({ queryKey: ['stores'] });
      const before = qc.getQueryData<Stores>(['stores'])?.find((s) => s.id === storeId)?.category_order ?? null;
      qc.setQueryData<Stores>(['stores'], (old) => old?.map((s) => (s.id === storeId ? { ...s, category_order: ids.length ? ids : null } : s)));
      return { before };
    },
    onError: (_err, _ids, saved) => {
      setDraft(null);
      // Refetching is no way back when the server cannot be reached.
      if (saved) qc.setQueryData<Stores>(['stores'], (old) => old?.map((s) => (s.id === storeId ? { ...s, category_order: saved.before } : s)));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['stores'] }),
  });

  return (
    <Modal align="end" onClose={onClose} className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet flex flex-col">
      <div role="dialog" aria-modal="true" aria-labelledby="aisles-title" className="flex flex-col min-h-0">
        <div className="sheet-grabber" />
        <h3 id="aisles-title" className="text-lg font-bold text-forest-500 mb-1">{t('aisles.title', { store: store?.name ?? '' })}</h3>
        <p className="text-sm text-muted mb-3">{t('aisles.hint')}</p>
        {save.isError && <p role="alert" className="text-[13px] text-[var(--color-warn)] mb-2">{t('aisles.error')}</p>}

        {/* Only the rows scroll, so that the buttons stay in reach. */}
        <div className="flex-1 min-h-0 overflow-y-auto -mx-2 px-2 py-1 mb-3">
          <Reorderable className="grp" items={rows} getId={(c) => c.id} onReorder={(ids) => save.mutate(ids)}>
            {(category) => {
              const index = rows.indexOf(category);
              const name = translateCategoryName(category.name, t);
              const move = (step: -1 | 1) => save.mutate(moveBy(rows, index, step).map((c) => c.id));
              return (
                <div className="row" style={{ padding: '0 4px 0 12px', cursor: 'default' }}>
                  <IconTile emoji={category.emoji} name={category.name} size={32} />
                  <span className="flex-1 min-w-0 truncate text-[16px] font-semibold">{name}</span>
                  <button type="button" onClick={() => move(-1)} disabled={index === 0} aria-label={t('aisles.up', { name })}
                    className="w-11 h-11 flex items-center justify-center shrink-0 text-[var(--color-tint)] disabled:opacity-25">
                    <ArrowUp size={18} />
                  </button>
                  <button type="button" onClick={() => move(1)} disabled={index === rows.length - 1} aria-label={t('aisles.down', { name })}
                    className="w-11 h-11 flex items-center justify-center shrink-0 text-[var(--color-tint)] disabled:opacity-25">
                    <ArrowDown size={18} />
                  </button>
                </div>
              );
            }}
          </Reorderable>
        </div>

        <div className="flex gap-2">
          <button type="button" onClick={() => save.mutate([])} disabled={!order?.length} className="gbtn flex-1 disabled:opacity-40">{t('aisles.reset')}</button>
          <button type="button" onClick={onClose} className="cta flex-1">{t('aisles.done')}</button>
        </div>
      </div>
    </Modal>
  );
}
