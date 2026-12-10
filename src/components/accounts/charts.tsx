"use client";

import * as React from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatINR } from "@/lib/money";

export const C = { brand: "#1d1d1b", brandSoft: "#a7a49c", paid: "#168052", amber: "#c27a12", blue: "#2f6fb2", red: "#dc2626", slate: "#a7a49c", grid: "#efece5", sales: "#4338ca", purchase: "#be185d", gst: "#7c3aed", gstSoft: "#c4b5fd" };

const axis = { fontSize: 11.5, fill: "#8a877f" };
const short = (v: number) => formatINR(v, { compact: true });
const num = (rows: Record<string, unknown>[], keys: string[]) => rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, Number(r[k])])) }));

function Tip({ active, payload, label }: { active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl bg-[#1d1d1b] px-3.5 py-2.5 text-[12px] text-white shadow-[var(--shadow-pop)]">
      {label && <div className="mb-1 font-semibold">{label}</div>}
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="size-2 rounded-full" style={{ background: p.color }} />
          <span className="text-white/60">{p.name}</span>
          <span className="tnum ml-auto pl-3 font-medium">{formatINR(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export function Bars({ data, x, series, height = 240, stacked }: { data: Record<string, unknown>[]; x: string; series: { key: string; name: string; color: string }[]; height?: number; stacked?: boolean }) {
  const d = num(data, series.map((s) => s.key));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={d} barGap={4} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke={C.grid} />
        <XAxis dataKey={x} tick={axis} tickLine={false} axisLine={false} />
        <YAxis tick={axis} tickLine={false} axisLine={false} tickFormatter={short} width={64} />
        <Tooltip content={<Tip />} cursor={{ fill: "#f4f1ea" }} />
        {series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: "#77756f" }} />}
        {series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={stacked ? 0 : [6, 6, 6, 6]} maxBarSize={26} stackId={stacked ? "a" : undefined} animationBegin={150 + i * 180} animationDuration={900} animationEasing="ease-out" />)}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function Lines({ data, x, series, height = 240, area }: { data: Record<string, unknown>[]; x: string; series: { key: string; name: string; color: string }[]; height?: number; area?: boolean }) {
  const d = num(data, series.map((s) => s.key));
  if (area)
    return (
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={d} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <defs>
            {series.map((s) => (
              <linearGradient key={s.key} id={`g-${s.key}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid vertical={false} stroke={C.grid} />
          <XAxis dataKey={x} tick={axis} tickLine={false} axisLine={false} />
          <YAxis tick={axis} tickLine={false} axisLine={false} tickFormatter={short} width={64} />
          <Tooltip content={<Tip />} />
          {series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: "#77756f" }} />}
          {series.map((s, i) => <Area key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2.5} fill={`url(#g-${s.key})`} activeDot={{ r: 5, strokeWidth: 2, stroke: "#fff" }} animationBegin={150 + i * 200} animationDuration={1400} animationEasing="ease-out" />)}
        </AreaChart>
      </ResponsiveContainer>
    );
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={d} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke={C.grid} />
        <XAxis dataKey={x} tick={axis} tickLine={false} axisLine={false} />
        <YAxis tick={axis} tickLine={false} axisLine={false} tickFormatter={short} width={64} />
        <Tooltip content={<Tip />} />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: "#77756f" }} />
        {series.map((s, i) => <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2.5} dot={false} activeDot={{ r: 5, strokeWidth: 2, stroke: "#fff" }} animationBegin={150 + i * 200} animationDuration={1400} animationEasing="ease-out" />)}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function Donut({ data, colors, centre }: { data: { name: string; value: number; sub?: string }[]; colors: string[]; centre?: { label: string; value: string } }) {
  const total = data.reduce((a, b) => a + b.value, 0);
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative size-[168px] shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={total ? data : [{ name: "None", value: 1 }]} dataKey="value" nameKey="name" innerRadius={58} outerRadius={82} paddingAngle={total ? 3 : 0} cornerRadius={total ? 6 : 0} stroke="none" startAngle={90} endAngle={-270} animationBegin={200} animationDuration={1100} animationEasing="ease-out">
              {(total ? data : [{ name: "None" }]).map((_, i) => <Cell key={i} fill={total ? colors[i % colors.length] : "#efece5"} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        {centre && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <div className="text-[11px] text-muted">{centre.label}</div>
              <div className="tnum text-[22px] font-bold tracking-[-0.03em]">{centre.value}</div>
            </div>
          </div>
        )}
      </div>
      <ul className="w-full space-y-2">
        {data.map((d, i) => (
          <li key={d.name} className="flex items-center gap-2 text-[12.5px]">
            <span className="size-2.5 rounded-full" style={{ background: colors[i % colors.length] }} />
            <span className="text-ink-2">{d.name}</span>
            <span className="tnum ml-auto font-medium">{d.sub ?? d.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
