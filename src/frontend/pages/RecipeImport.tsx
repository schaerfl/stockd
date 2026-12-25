import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ForkKnife, Loader, ShieldCheck, TriangleWarning } from '../lib/ui-icons';
import { api } from '../lib/api';
import { IconTile } from '../lib/icons';
import { useI18n } from '../i18n/I18nContext';
import { formatAmount, isStaple, parseIngredients, stem, toBuy, type Ingredient } from '../lib/ingredientParse';
import { guessCategory } from '../lib/foodCategory';
import { pressable } from '../lib/a11y';
import PageHeader from '../components/PageHeader';
import Stepper from '../components/Stepper';

type Recipe = { title: string; servings: number | null; ingredients: Ingredient[] };

/** The link in what was pasted or shared, if it is a link and not a recipe. */
function findLink(text: string): string | null {
  const s = text.trim();
  if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+([/?#]\S*)?$/i.test(s)) return s;
  // Apps share "Look at this: https://…"; an ingredient list has more lines.
  const urls = s.match(/https?:\/\/\S+/gi);
  return urls?.length === 1 && s.split('\n').filter((l) => l.trim()).length <= 3 ? urls[0] : null;
}

// Paste a link or the ingredients, check the result, add it to a list.
// Query: ?list=<id> from a list; ?url= / ?text= from the phone's share sheet.
export default function RecipeImport() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();

  const shared = params.get('url') || params.get('text') || '';
  const [input, setInput] = useState(shared);
  const [error, setError] = useState('');
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [servings, setServings] = useState(1);
  // Only what the user changed; the rest follows stock and staples, also when
  // the stock arrives after the recipe.
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  const [chosenList, setChosenList] = useState(params.get('list') ?? '');

  const { data: lists = [], isSuccess: listsLoaded } = useQuery({ queryKey: ['lists'], queryFn: api.getLists });
  const { data: stock = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const { data: known = [] } = useQuery({ queryKey: ['searchItems', ''], queryFn: () => api.searchItems({}) });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const listId = lists.some((l) => l.id === chosenList) ? chosenList : lists[0]?.id;
  const { data: groups = [], isSuccess: itemsLoaded } = useQuery({
    queryKey: ['items', listId],
    queryFn: () => api.getItems(listId!),
    enabled: !!listId,
  });

  const read = useMutation({
    mutationFn: async (text: string): Promise<Recipe> => {
      const link = findLink(text);
      const raw = link ? await api.importRecipe(link) : { title: '', servings: null, ingredients: text.split('\n') };
      const ingredients = parseIngredients(raw.ingredients);
      if (ingredients.length === 0) throw { status: link ? 422 : 0 };
      return { ...raw, ingredients };
    },
    onMutate: () => setError(''),
    onSuccess: (r) => {
      setRecipe(r);
      setServings(r.servings ?? 1);
      setTicks({});
    },
    onError: (err: { status?: number }) => setError(t(
      err.status === 0 ? 'recipe.errorText' : err.status === 400 ? 'recipe.errorUrl' : err.status === 422 ? 'recipe.errorNone' : 'recipe.errorLoad',
    )),
  });

  // A shared link is read at once; there is nothing left to type.
  const started = useRef(false);
  useEffect(() => {
    if (shared && !started.current) {
      started.current = true;
      read.mutate(shared);
    }
  }, [shared, read]);

  const scale = recipe ? servings / (recipe.servings ?? 1) : 1;

  const rows = useMemo(() => {
    if (!recipe) return [];
    const home = new Map(stock.filter((s) => s.quantity > 0).map((s) => [stem(s.name), s]));
    const catalogue = new Map(known.map((k) => [stem(k.name), k]));
    const open = new Map(groups.flatMap((g) => g.items).filter((i) => !i.is_checked).map((i) => [stem(i.name), i]));
    return recipe.ingredients.map((ing, i) => {
      const buy = toBuy(ing, scale, locale);
      const key = stem(buy.name);
      // "Rote Zwiebeln" is not in the catalogue, but "Zwiebeln" knows the shelf.
      const like = catalogue.get(key) ?? key.split(' ').reverse().map((w) => catalogue.get(w)).find(Boolean);
      const guess = like?.category_id ? undefined : guessCategory(buy.name);
      const categoryId = like?.category_id ?? categories.find((c) => c.name === guess)?.id;
      const atHome = home.get(key);
      return {
        ...buy, i, atHome,
        onList: open.get(key),
        // The household's own spelling, so stock and history keep matching.
        name: catalogue.get(key)?.name ?? atHome?.name ?? buy.name,
        category: categories.find((c) => c.id === categoryId),
        ticked: ticks[i] ?? !(atHome || isStaple(buy.name)),
      };
    });
  }, [recipe, stock, known, categories, groups, scale, locale, ticks]);

  const chosen = rows.filter((r) => r.ticked);
  const amount = (quantity: number, unit: string | null) => `${formatAmount(quantity, locale)} ${unit || 'pcs'}`;

  const add = useMutation({
    mutationFn: async () => {
      // One after the other: they keep the recipe's order on the list.
      for (const r of chosen) {
        if (r.onList && (r.onList.unit || 'pcs') === r.unit) {
          await api.updateItem(listId!, r.onList.id, {
            quantity: Math.min(99999, r.onList.quantity + r.quantity),
            // The amounts of two recipes belong together: "2 EL, 1 TL".
            ...(r.note && { note: [r.onList.note, r.note].filter(Boolean).join(', ').slice(0, 500) }),
          });
        } else {
          await api.addItem(listId!, {
            name: r.name, quantity: r.quantity, unit: r.unit,
            category_id: r.category?.id, note: r.note || undefined,
          });
        }
        // Done ones lose their tick, so trying again after an error adds only the rest.
        setTicks((old) => ({ ...old, [r.i]: false }));
      }
    },
    onMutate: () => setError(''),
    onSuccess: () => navigate(`/lists/${listId}`, { replace: true }),
    onError: () => setError(t('recipe.errorAdd')),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['items', listId] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['searchItems'] });
    },
  });

  const back = () => navigate(params.get('list') ? `/lists/${params.get('list')}` : '/');
  const noLists = listsLoaded && lists.length === 0;
  const allTicked = rows.length > 0 && chosen.length === rows.length;

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <PageHeader
        title={recipe ? recipe.title || t('recipe.untitled') : t('recipe.title')}
        back={{ label: t('listDetail.back'), onClick: back }}
        actions={recipe && (
          <button onClick={() => { setRecipe(null); setInput(''); setError(''); }} disabled={add.isPending}
            className="h-11 px-2 text-[15px] font-bold text-[var(--color-tint)] whitespace-nowrap">
            {t('recipe.other')}
          </button>
        )}
      />

      <div className="flex-1 px-4 pt-1 pb-6 overflow-y-auto scroll-container flex flex-col gap-3">
        {error && (
          <p role="alert" className="flex items-start gap-2.5 text-[14px] leading-[1.45] text-red-600 bg-red-50 p-3 rounded-xl">
            <TriangleWarning size={16} className="shrink-0 mt-0.5" />
            {error}
          </p>
        )}

        {!recipe ? (
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (input.trim()) read.mutate(input); }}>
            <div className="scan-hero flex flex-col items-center text-center gap-3 py-8 px-6">
              <span className="w-14 h-14 rounded-[18px] bg-[var(--color-tint-soft)] text-[var(--color-tint)] flex items-center justify-center">
                <ForkKnife size={26} />
              </span>
              <h2 className="text-[20px] font-extrabold tracking-[-0.02em]">{t('recipe.subtitle')}</h2>
              <p className="text-[14px] leading-[1.45] text-[var(--color-label-2)] max-w-[280px]">{t('recipe.hint')}</p>
            </div>
            <div>
              <label className="lbl" htmlFor="recipe-input">{t('recipe.inputLabel')}</label>
              <textarea id="recipe-input" className="input" rows={5} value={input} autoFocus
                style={{ height: 'auto', resize: 'vertical', paddingTop: 12, paddingBottom: 12 }}
                placeholder={t('recipe.placeholder')}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends a link; in a list of ingredients it is a new line.
                  if (e.key === 'Enter' && !e.shiftKey && findLink(input)) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
                }} />
            </div>
            <button type="submit" disabled={!input.trim() || read.isPending} className="cta flex items-center justify-center gap-2">
              {read.isPending && <Loader size={18} className="animate-spin" />}
              {read.isPending ? t('recipe.reading') : t('recipe.read')}
            </button>
            <p className="flex items-start gap-2.5 px-1 pt-1 text-[13px] leading-[1.45] text-[var(--color-label-2)]">
              <ShieldCheck size={16} className="shrink-0 mt-0.5" />
              {t('recipe.privacy')}
            </p>
          </form>
        ) : (
          <>
            <div className="grp">
              <div className="row" style={{ cursor: 'default' }}>
                <span className="flex-1 text-[16px] font-semibold">{t(recipe.servings ? 'recipe.servings' : 'recipe.times')}</span>
                <Stepper value={recipe.servings ? servings : `${servings}×`}
                  onDec={() => setServings((n) => Math.max(1, n - 1))}
                  onInc={() => setServings((n) => Math.min(100, n + 1))}
                  decLabel={t('common.decrease')} incLabel={t('common.increase')} disabled={add.isPending} />
              </div>
              {!noLists && (
                <div className="row" style={{ cursor: 'default' }}>
                  <label htmlFor="recipe-list" className="flex-1 text-[16px] font-semibold">{t('recipe.list')}</label>
                  <select id="recipe-list" value={listId ?? ''} disabled={add.isPending} onChange={(e) => setChosenList(e.target.value)}>
                    {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            {noLists && <p className="text-[14px] text-[var(--color-label-2)] px-1">{t('recipe.noLists')}</p>}

            <div className="flex items-center justify-between px-1">
              <span className="text-[13px] font-semibold text-[var(--color-label-2)]">{t('recipe.ingredients')}</span>
              <button disabled={add.isPending} className="h-11 text-[14px] font-bold text-[var(--color-tint)]"
                onClick={() => setTicks(Object.fromEntries(rows.map((r) => [r.i, !allTicked])))}>
                {t(allTicked ? 'recipe.none' : 'recipe.all')}
              </button>
            </div>
            <div className="grp">
              {rows.map((r) => (
                <div key={r.i} {...pressable(() => { if (!add.isPending) setTicks((old) => ({ ...old, [r.i]: !r.ticked })); })}
                  role="checkbox" aria-checked={r.ticked} className="row">
                  <span className={`cbx ${r.ticked ? 'on' : ''}`}>
                    <svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7" /></svg>
                  </span>
                  <div className={`nm ${r.ticked ? '' : 'opacity-60'}`}>
                    <div className="t">{r.name}</div>
                    <div className="s">
                      {[
                        r.note,
                        r.atHome && t('recipe.atHome', { amount: amount(r.atHome.quantity, r.atHome.unit) }),
                        r.onList && t('recipe.onList', { amount: amount(r.onList.quantity, r.onList.unit) }),
                      ].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <span className={`text-[15px] font-bold tabular-nums whitespace-nowrap ${r.ticked ? '' : 'opacity-60'}`}>{amount(r.quantity, r.unit)}</span>
                  {r.category && <IconTile emoji={r.category.emoji} name={r.category.name} size={32} />}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {recipe && (
        <div className="shrink-0 px-4 pt-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
          {noLists ? (
            <button className="cta" onClick={() => navigate('/lists/new')}>{t('newList.title')}</button>
          ) : (
            <button className="cta flex items-center justify-center gap-2" onClick={() => add.mutate()}
              disabled={chosen.length === 0 || !listId || !itemsLoaded || add.isPending}>
              {add.isPending && <Loader size={18} className="animate-spin" />}
              {chosen.length === 0 ? t('recipe.nothing') : chosen.length === 1 ? t('recipe.addOne') : t('recipe.addMany', { count: chosen.length })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
