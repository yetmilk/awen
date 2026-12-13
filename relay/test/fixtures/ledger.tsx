// 示例 React 交互稿：记账首页（本月支出、预算条、近 7 天走势、分类、最近账目）
import { useMemo, useState } from 'react';
import { Coffee, ShoppingBag, Bus, Home, Plus, Wallet, TrendingDown } from 'lucide-react';
import { ResponsiveContainer, AreaChart, Area, XAxis, Tooltip, PieChart, Pie, Cell } from 'recharts';

type Cat = 'food' | 'shop' | 'traffic' | 'home';

interface Entry {
  id: number;
  cat: Cat;
  note: string;
  amount: number;
  day: string;
}

const CATS: Record<Cat, { name: string; color: string; Icon: typeof Coffee }> = {
  food: { name: '餐饮', color: '#f97316', Icon: Coffee },
  shop: { name: '购物', color: '#8b5cf6', Icon: ShoppingBag },
  traffic: { name: '交通', color: '#0ea5e9', Icon: Bus },
  home: { name: '居家', color: '#10b981', Icon: Home },
};

const WEEK = [
  { d: '周一', v: 42 },
  { d: '周二', v: 18 },
  { d: '周三', v: 96 },
  { d: '周四', v: 30 },
  { d: '周五', v: 64 },
  { d: '周六', v: 128 },
  { d: '周日', v: 55 },
];

const START: Entry[] = [
  { id: 1, cat: 'food', note: '午饭 · 牛肉面', amount: 28, day: '今天' },
  { id: 2, cat: 'traffic', note: '地铁', amount: 6, day: '今天' },
  { id: 3, cat: 'shop', note: '超市日用品', amount: 86, day: '昨天' },
  { id: 4, cat: 'home', note: '电费', amount: 145, day: '12月3日' },
];

const BUDGET = 3000;

export default function App() {
  const [list, setList] = useState<Entry[]>(START);
  const total = useMemo(() => 1980 + list.reduce((s, e) => s + e.amount, 0), [list]);
  const pct = Math.min(100, Math.round((total / BUDGET) * 100));
  const byCat = (Object.keys(CATS) as Cat[]).map((c) => ({
    name: CATS[c].name,
    color: CATS[c].color,
    value: list.filter((e) => e.cat === c).reduce((s, e) => s + e.amount, 0) + 100,
  }));

  const add = () =>
    setList((l) => [{ id: Date.now(), cat: 'food', note: '奶茶', amount: 16, day: '今天' }, ...l]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <header className="bg-gradient-to-br from-indigo-600 to-violet-500 px-5 pb-16 pt-8 text-white">
        <div className="flex items-center gap-2 text-sm opacity-80">
          <Wallet size={16} /> 12 月支出
        </div>
        <div id="total" className="mt-1 text-4xl font-bold tracking-tight">¥{total.toLocaleString()}</div>
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/25">
          <div className={`h-full rounded-full ${pct > 85 ? 'bg-amber-300' : 'bg-white'}`} style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-2 flex justify-between text-xs opacity-80">
          <span>已用预算 {pct}%</span>
          <span>预算 ¥{BUDGET.toLocaleString()}</span>
        </div>
      </header>

      <main className="-mt-10 space-y-4 px-4 pb-24">
        <section className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">近 7 天</h2>
            <span className="flex items-center gap-1 text-xs text-emerald-600">
              <TrendingDown size={14} /> 比上周少 12%
            </span>
          </div>
          <div className="h-32">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={WEEK} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
                <defs>
                  <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="d" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <Tooltip formatter={(v) => [`¥${v}`, '支出']} />
                <Area type="monotone" dataKey="v" stroke="#6366f1" strokeWidth={2} fill="url(#g)" isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="flex items-center gap-4 rounded-2xl bg-white p-4 shadow-sm">
          <div className="h-24 w-24 shrink-0">
            <PieChart width={96} height={96}>
              <Pie data={byCat} dataKey="value" innerRadius={28} outerRadius={46} paddingAngle={2} isAnimationActive={false}>
                {byCat.map((c) => (
                  <Cell key={c.name} fill={c.color} />
                ))}
              </Pie>
            </PieChart>
          </div>
          <ul className="grid flex-1 grid-cols-2 gap-2 text-sm">
            {byCat.map((c) => (
              <li key={c.name} className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.color }} />
                {c.name}
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-2xl bg-white p-2 shadow-sm">
          <h2 className="px-2 pb-1 pt-2 font-semibold">最近账目</h2>
          <ul>
            {list.map((e) => {
              const { Icon, color, name } = CATS[e.cat];
              return (
                <li key={e.id} className="flex items-center gap-3 rounded-xl px-2 py-3">
                  <span className="grid h-10 w-10 place-items-center rounded-full" style={{ background: `${color}1a`, color }}>
                    <Icon size={18} />
                  </span>
                  <div className="flex-1">
                    <div className="text-sm font-medium">{e.note}</div>
                    <div className="text-xs text-slate-400">
                      {name} · {e.day}
                    </div>
                  </div>
                  <div className="font-semibold">-¥{e.amount}</div>
                </li>
              );
            })}
          </ul>
        </section>
      </main>

      <button
        id="add"
        onClick={add}
        className="fixed bottom-6 right-6 grid h-14 w-14 place-items-center rounded-full bg-indigo-600 text-white shadow-lg shadow-indigo-300 active:scale-95"
        aria-label="记一笔"
      >
        <Plus size={26} />
      </button>
    </div>
  );
}
