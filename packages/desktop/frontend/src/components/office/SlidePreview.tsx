import type { CSSProperties } from 'react';

import { OfficeChartView } from './OfficeChartView';
import { RunText } from './WordPreview';
import type { SlideItem, SlidePara, SlidePreviewData } from '@/lib/officeFiles';

const ALIGN: Record<string, CSSProperties['textAlign']> = { ctr: 'center', r: 'right', just: 'justify', l: 'left' };

function Paras({ paras }: { paras: SlidePara[] }) {
	return paras.map((para, i) => (
		<div key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]" style={{ position: 'relative', textAlign: ALIGN[para.align] ?? 'left', paddingLeft: para.indent, textIndent: para.bullet ? 0 : -para.hang, marginTop: i ? para.before : 0, lineHeight: para.spacing * 1.24, fontSize: para.size, minHeight: '1em' }}>
			{para.bullet && <span style={{ position: 'absolute', left: para.indent - Math.max(para.hang, para.size * 0.8), color: para.runs[0]?.color }}>{para.bullet}</span>}
			<RunText runs={para.runs} unit="px" />
		</div>
	));
}

function Item({ item }: { item: SlideItem }) {
	const box: CSSProperties = { position: 'absolute', left: item.x, top: item.y, width: item.w, height: item.h, transform: item.rotate ? `rotate(${item.rotate}deg)` : undefined };
	if (item.kind === 'line') return <div style={{ ...box, height: Math.max(item.h, item.lineWidth ?? 1), background: item.h < 3 || item.w < 3 ? item.line ?? '#999' : undefined, width: Math.max(item.w, item.lineWidth ?? 1) }} />;
	if (item.kind === 'image') {
		if (!item.src) return <div style={{ ...box, background: '#eef0f2' }} />;
		const [l, t, r, b] = item.crop ?? [0, 0, 0, 0];
		return <div style={{ ...box, overflow: 'hidden' }}><img src={item.src} alt={item.alt ?? ''} style={{ position: 'absolute', maxWidth: 'none', width: `${100 / (1 - l - r)}%`, height: `${100 / (1 - t - b)}%`, left: `${-l / (1 - l - r) * 100}%`, top: `${-t / (1 - t - b) * 100}%` }} /></div>;
	}
	if (item.kind === 'chart') return <div style={box}>{item.chart && <OfficeChartView chart={item.chart} width={item.w} height={item.h} size={12} />}</div>;
	if (item.kind === 'table' && item.table) {
		const total = item.table.widths.reduce((a, b) => a + b, 0) || 1;
		return (
			<table style={{ ...box, height: undefined, borderCollapse: 'collapse', tableLayout: 'fixed' }}>
				<colgroup>{item.table.widths.map((width, i) => <col key={i} style={{ width: `${width / total * 100}%` }} />)}</colgroup>
				<tbody>{item.table.rows.map((row, r) => <tr key={r} style={{ height: row.height, borderBottom: '1px solid #d5d9de' }}>{row.cells.map((cell, c) => !cell.merged && <td key={c} colSpan={cell.span} rowSpan={cell.rowSpan} style={{ background: cell.fill && cell.fill !== 'none' ? cell.fill : undefined, padding: '4px 9px', verticalAlign: 'middle' }}><Paras paras={cell.paras} /></td>)}</tr>)}</tbody>
			</table>
		);
	}
	if (item.kind === 'other') return <div style={{ ...box, background: '#eef0f2' }} />;
	const [top, right, bottom, left] = item.inset ?? [0, 0, 0, 0];
	return (
		<div style={{ ...box, background: item.fill && item.fill !== 'none' ? item.fill : undefined, border: item.line && item.line !== 'none' ? `${item.lineWidth ?? 1}px solid ${item.line}` : undefined, ...({ cornerShape: 'round' } as CSSProperties), borderRadius: item.shape === 'ellipse' ? '50%' : item.shape === 'roundRect' ? Math.min(item.w, item.h) * 0.06 : undefined, padding: `${top}px ${right}px ${bottom}px ${left}px`, display: 'flex', flexDirection: 'column', justifyContent: item.anchor === 'ctr' ? 'center' : item.anchor === 'b' ? 'flex-end' : 'flex-start', whiteSpace: item.wrap === false ? 'nowrap' : undefined }}>
			{item.paras && <Paras paras={item.paras} />}
		</div>
	);
}

export function SlidePreview({ data, room }: { data: SlidePreviewData; room: number }) {
	const width = Math.min(room, 980);
	const scale = width / data.width;
	return (
		<ol className="flex flex-col items-center gap-5 py-6">
			{data.slides.map((slide, i) => (
				<li key={i} className="flex flex-col gap-2" style={{ width, contentVisibility: 'auto', containIntrinsicSize: `${width}px ${data.height * scale + 40}px` }}>
					<div data-office-slide className="relative overflow-hidden shadow-sm" style={{ width, height: data.height * scale, background: slide.background }}>
						<div style={{ width: data.width, height: data.height, transform: `scale(${scale})`, transformOrigin: '0 0', position: 'relative' }}>{slide.items.map((item, n) => <Item key={`${item.id}-${n}`} item={item} />)}</div>
					</div>
					<div className="flex gap-3 text-xs text-muted-foreground"><span className="shrink-0 tabular-nums">{i + 1}</span>{slide.notes && <p className="whitespace-pre-wrap">{slide.notes}</p>}</div>
				</li>
			))}
		</ol>
	);
}
