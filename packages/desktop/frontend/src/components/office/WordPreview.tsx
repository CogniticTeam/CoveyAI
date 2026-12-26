import { useMemo, type CSSProperties } from 'react';

import { OfficeChartView } from './OfficeChartView';
import type { OfficeRun, WordBlock, WordPreviewData } from '@/lib/officeFiles';

export function RunText({ runs, unit }: { runs: OfficeRun[]; unit: string }) {
	return runs.map((run, i) => (
		<span key={i} style={{ fontSize: `${run.size}${unit}`, fontWeight: run.bold ? 700 : undefined, fontStyle: run.italic ? 'italic' : undefined, textDecoration: [run.underline && 'underline', run.strike && 'line-through'].filter(Boolean).join(' ') || undefined, color: run.color, ...(run.code ? { fontFamily: 'Courier New, monospace', background: '#f1f2f4' } : {}) }}>{run.text}</span>
	));
}

function Block({ block, width }: { block: WordBlock; width: number }) {
	if (block.type === 'pagebreak') return null;
	if (block.type === 'image') {
		const box: CSSProperties = { width: `${Math.min(block.width || width, width)}pt`, aspectRatio: block.width && block.height ? `${block.width} / ${block.height}` : undefined };
		return <div className="my-[6pt] flex justify-center">{block.src ? <img src={block.src} alt={block.alt} style={box} /> : <div style={box} className="bg-neutral-100" />}</div>;
	}
	if (block.type === 'chart') {
		const size = Math.min(block.width || width, width);
		return <div className="my-[6pt] flex justify-center"><div style={{ width: `${size}pt`, height: `${block.height || 220}pt` }}>{block.chart && <OfficeChartView chart={block.chart} width={size} height={block.height || 220} size={9} />}</div></div>;
	}
	if (block.type === 'table') {
		const total = block.widths.reduce((a, b) => a + b, 0) || 1;
		return (
			<table className="w-full table-fixed border-collapse border-y border-neutral-400">
				<colgroup>{block.widths.map((w, i) => <col key={i} style={{ width: `${w / total * 100}%` }} />)}</colgroup>
				<tbody>{block.rows.map((row, r) => (
					<tr key={r} className="border-b border-neutral-200">{row.map((cell, c) => (
						<td key={c} colSpan={cell.span} style={{ background: cell.fill }} className="px-[5pt] py-[1pt] align-middle">{!cell.merged && cell.blocks.map((inner, i) => <Block key={i} block={inner} width={width / Math.max(1, row.length)} />)}</td>
					))}</tr>
				))}</tbody>
			</table>
		);
	}
	const size = block.runs[0]?.size ?? 10.5;
	return (
		<div
			style={{ textAlign: block.align, lineHeight: block.line ? Math.max(1.2, block.line * 1.24) : 1.3, paddingTop: `${block.before}pt`, paddingBottom: `${block.after}pt`, paddingLeft: `${block.list ? block.list.indent : block.indent}pt`, textIndent: block.first && !block.list ? `${block.first}pt` : undefined, background: block.fill, minHeight: block.runs.length ? undefined : `${size}pt` }}
			className="relative whitespace-pre-wrap [overflow-wrap:anywhere]"
		>
			{block.list && <span className="absolute text-right" style={{ left: 0, width: `${block.list.indent - 5}pt`, fontSize: `${size}pt` }}>{block.list.text}</span>}
			{block.rule ? <hr className="border-neutral-300" /> : <RunText runs={block.runs} unit="pt" />}
		</div>
	);
}

/** The document as one flowing column, split where the author asked for a new page. Word decides the real page ends. */
export function WordPreview({ data, room }: { data: WordPreviewData; room: number }) {
	const pages = useMemo(() => {
		const list: WordBlock[][] = [[]];
		for (const block of data.blocks) { if (block.type === 'pagebreak') { if (list.at(-1)!.length) list.push([]); } else list.at(-1)!.push(block); }
		return list.filter(page => page.length);
	}, [data]);
	const { page } = data;
	const width = page.width - page.left - page.right;
	const zoom = Math.min(1.1, room / (page.width * 4 / 3));
	return (
		<div className="flex flex-col items-center gap-5 py-6" style={{ zoom }}>
			{pages.map((blocks, i) => (
				<article key={i} data-office-page className="bg-white text-[#1f2933] shadow-sm" style={{ width: `${page.width}pt`, minHeight: pages.length > 1 && i < pages.length - 1 ? `${Math.min(page.height, 420)}pt` : undefined, padding: `${Math.min(page.top, 56)}pt ${page.right}pt ${Math.min(page.bottom, 56)}pt ${page.left}pt` }}>
					{blocks.map((block, b) => <Block key={b} block={block} width={width} />)}
				</article>
			))}
		</div>
	);
}
