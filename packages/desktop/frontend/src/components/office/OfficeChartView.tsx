import type { OfficeChart } from '@/lib/officeFiles';

const INK = '#4b5563';
const GRID = '#e5e7eb';

function shown(value: number, format = 'General'): string {
	if (format.includes('%')) return `${Number((value * 100).toFixed(format.includes('.0') ? 1 : 0))}%`;
	const money = /[¥$€£]/.exec(format)?.[0] ?? '';
	return money + value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** A round step so the axis reads 0, 20, 40 … */
function scale(values: number[], zero: boolean) {
	let low = Math.min(...values);
	let high = Math.max(...values);
	if (!Number.isFinite(low)) { low = 0; high = 1; }
	if (zero || low > 0) low = Math.min(0, low);
	if (high < 0) high = 0;
	if (low === high) high = low + 1;
	const raw = (high - low) / 5;
	const unit = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 2.5, 5, 10].map(n => n * unit).find(n => n >= raw) ?? raw;
	const from = Math.floor(low / step) * step;
	const to = Math.ceil(high / step) * step;
	return { from, to, ticks: Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => Number((from + i * step).toPrecision(12))) };
}
const cut = (text: string, room: number) => (text.length > room ? `${text.slice(0, Math.max(1, room - 1))}…` : text);

/** Draws a chart read from an Office file. `width` and `height` are the units the text is sized in. */
export function OfficeChartView({ chart, width, height, size = 10 }: { chart: OfficeChart; width: number; height: number; size?: number }) {
	const { type, categories, series } = chart;
	const color = (index: number) => chart.colors[index % chart.colors.length];
	const top = chart.title ? size * 2.6 : size;
	const title = chart.title && <text x={width / 2} y={size * 1.7} textAnchor="middle" fontSize={size * 1.2} fontWeight={600} fill="#1f2937">{cut(chart.title, Math.floor(width / size / 0.7))}</text>;
	const frame = (children: React.ReactNode) => (
		<svg viewBox={`0 0 ${width} ${height}`} width="100%" height="100%" role="img" aria-label={chart.title || series.map(item => item.name).join(', ')} fontSize={size} fill={INK}>{title}{children}</svg>
	);

	if (type === 'pie' || type === 'doughnut') {
		const values = (series[0]?.values ?? []).map(value => Math.max(0, value ?? 0));
		const total = values.reduce((a, b) => a + b, 0) || 1;
		const radius = Math.max(10, Math.min(width * 0.32, (height - top - size) / 2 - size * 1.4));
		const cx = width * 0.38;
		const cy = top + (height - top) / 2;
		const inner = type === 'doughnut' ? radius * 0.58 : 0;
		const at = (angle: number, r: number) => `${cx + r * Math.sin(angle)} ${cy - r * Math.cos(angle)}`;
		const starts = values.map((_, i) => values.slice(0, i).reduce((a, b) => a + b, 0) / total * Math.PI * 2);
		return frame(<>
			{values.map((value, i) => {
				const start = starts[i];
				const end = start + Math.min(value / total, 0.99999) * Math.PI * 2;
				const large = end - start > Math.PI ? 1 : 0;
				const middle = (start + end) / 2;
				const label = inner ? (radius + inner) / 2 : radius + size * 1.5;
				const [x, y] = at(middle, label).split(' ').map(Number);
				return (
					<g key={i}>
						<path d={`M ${at(start, radius)} A ${radius} ${radius} 0 ${large} 1 ${at(end, radius)} L ${inner ? `${at(end, inner)} A ${inner} ${inner} 0 ${large} 0 ${at(start, inner)}` : `${cx} ${cy}`} Z`} fill={color(i)} stroke="#fff" strokeWidth={1.5} />
						{value / total > 0.03 && <text x={x} y={y + size * 0.35} textAnchor="middle" fill={inner ? '#fff' : INK}>{(value / total * 100).toFixed(1)}%</text>}
					</g>
				);
			})}
			{categories.slice(0, 14).map((name, i) => (
				<g key={i} transform={`translate(${width * 0.76} ${cy - Math.min(categories.length, 14) * size * 0.85 + i * size * 1.7})`}><rect width={size * 0.8} height={size * 0.8} fill={color(i)} /><text x={size * 1.3} y={size * 0.75}>{cut(name, Math.floor(width * 0.2 / size))}</text></g>
			))}
		</>);
	}

	const stacked = type.startsWith('stacked') || (type === 'area' && series.length > 1);
	const horizontal = type.endsWith('bar');
	const main = series.map((item, index) => ({ ...item, index })).filter(item => !item.line);
	const lines = series.map((item, index) => ({ ...item, index })).filter(item => item.line);
	const sums = categories.map((_, c) => main.reduce((sum, item) => sum + (item.values[c] ?? 0), 0));
	const axis = scale(stacked ? sums : main.flatMap(item => item.values.filter((v): v is number => v !== null)), true);
	const second = lines.length ? scale(lines.flatMap(item => item.values.filter((v): v is number => v !== null)), true) : null;
	const format = main[0]?.format;
	const labelWidth = (texts: string[]) => Math.max(size * 2, ...texts.map(text => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 1 : 0.56), 0) * size)) + size * 0.8;
	const legend = series.length > 1 ? size * 2.2 : 0;
	const left = horizontal ? Math.min(width * 0.35, labelWidth(categories)) : labelWidth(axis.ticks.map(tick => shown(tick, format)));
	const right = second ? labelWidth(second.ticks.map(tick => shown(tick, lines[0].format))) : size;
	const bottom = legend + size * 2.2;
	const plot = { x: left, y: top, w: Math.max(10, width - left - right), h: Math.max(10, height - top - bottom) };
	const along = (value: number, range = axis) => (value - range.from) / (range.to - range.from);
	const slot = (horizontal ? plot.h : plot.w) / Math.max(1, categories.length);
	const y = (value: number, range = axis) => plot.y + plot.h * (1 - along(value, range));
	const x = (value: number) => plot.x + plot.w * along(value);
	const center = (c: number) => plot.x + slot * (c + 0.5);
	const every = Math.max(1, Math.ceil(categories.length / Math.max(1, Math.floor(plot.w / (size * 3.2)))));
	const bars = type.includes('column') || horizontal;
	const group = slot * 0.62;
	const each = stacked ? group : group / Math.max(1, main.length);
	const labels = bars && !stacked && main.length === 1 && categories.length <= 12 && !lines.length;
	const path = (item: { values: (number | null)[] }, range = axis) => item.values.map((value, c) => (value === null ? '' : `${c === 0 || item.values[c - 1] === null ? 'M' : 'L'} ${center(c)} ${y(value, range)}`)).join(' ');
	const base = (series2: number, c: number) => main.slice(0, series2).reduce((sum, item) => sum + (item.values[c] ?? 0), 0);

	return frame(<>
		{axis.ticks.map(tick => (horizontal
			? <g key={tick}><line x1={x(tick)} x2={x(tick)} y1={plot.y} y2={plot.y + plot.h} stroke={GRID} strokeWidth={0.7} /><text x={x(tick)} y={plot.y + plot.h + size * 1.4} textAnchor="middle">{shown(tick, format)}</text></g>
			: <g key={tick}><line x1={plot.x} x2={plot.x + plot.w} y1={y(tick)} y2={y(tick)} stroke={GRID} strokeWidth={0.7} /><text x={plot.x - size * 0.5} y={y(tick) + size * 0.35} textAnchor="end">{shown(tick, format)}</text></g>))}
		{second?.ticks.map(tick => <text key={`s${tick}`} x={plot.x + plot.w + size * 0.5} y={y(tick, second) + size * 0.35}>{shown(tick, lines[0].format)}</text>)}
		{categories.map((name, c) => (horizontal
			? <text key={c} x={plot.x - size * 0.5} y={plot.y + slot * (c + 0.5) + size * 0.35} textAnchor="end">{cut(name, Math.floor(left / size) + 2)}</text>
			: c % every === 0 && <text key={c} x={center(c)} y={plot.y + plot.h + size * 1.4} textAnchor="middle">{cut(name, Math.max(2, Math.floor(slot * every / size * 1.4)))}</text>))}
		{bars && main.map((item, s) => item.values.map((value, c) => {
			if (value === null) return null;
			const from = stacked ? base(s, c) : 0;
			const offset = slot * c + (slot - group) / 2 + (stacked ? 0 : each * s);
			const box = horizontal
				? { x: Math.min(x(from), x(from + value)), y: plot.y + offset, width: Math.abs(x(from + value) - x(from)), height: each * 0.94 }
				: { x: plot.x + offset, y: Math.min(y(from), y(from + value)), width: each * 0.94, height: Math.abs(y(from + value) - y(from)) };
			return <g key={`${s}-${c}`}><rect {...box} fill={color(item.index)} />{labels && (horizontal ? <text x={box.x + box.width + size * 0.4} y={box.y + box.height / 2 + size * 0.35}>{shown(value, format)}</text> : <text x={box.x + box.width / 2} y={box.y - size * 0.4} textAnchor="middle">{shown(value, format)}</text>)}</g>;
		}))}
		{type === 'area' && main.map((item, s) => <path key={s} fill={color(item.index)} fillOpacity={0.85} d={`${item.values.map((value, c) => `${c ? 'L' : 'M'} ${center(c)} ${y(base(s, c) + (value ?? 0))}`).join(' ')} ${item.values.map((_, c) => `L ${center(item.values.length - 1 - c)} ${y(base(s, item.values.length - 1 - c))}`).join(' ')} Z`} />)}
		{(type === 'line' || type === 'scatter' ? main : lines).map(item => (
			<g key={item.index}><path d={path(item, item.line && second ? second : axis)} fill="none" stroke={color(item.index)} strokeWidth={2} strokeLinejoin="round" />{item.values.length <= 24 && item.values.map((value, c) => value !== null && <circle key={c} cx={center(c)} cy={y(value, item.line && second ? second : axis)} r={2.6} fill={color(item.index)} />)}</g>
		))}
		{legend > 0 && (
			<g transform={`translate(${width / 2 - series.reduce((sum, item) => sum + labelWidth([item.name]) + size * 1.6, 0) / 2} ${height - size * 1.3})`}>
				{series.map((item, i) => <g key={i} transform={`translate(${series.slice(0, i).reduce((sum, other) => sum + labelWidth([other.name]) + size * 1.6, 0)} 0)`}><rect width={size * 0.8} height={size * 0.8} fill={color(i)} /><text x={size * 1.2} y={size * 0.75}>{item.name}</text></g>)}
			</g>
		)}
	</>);
}
