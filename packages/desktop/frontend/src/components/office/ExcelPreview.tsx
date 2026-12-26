import { useState } from 'react';

import { OfficeChartView } from './OfficeChartView';
import { useTranslation } from '@/i18n/useI18n';
import type { ExcelPreviewData } from '@/lib/officeFiles';
import { cn } from '@/lib/utils';

const column = (index: number): string => (index < 26 ? '' : column(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + index % 26);

export function ExcelPreview({ data }: { data: ExcelPreviewData }) {
	const { t } = useTranslation();
	const [active, setActive] = useState(0);
	const [picked, setPicked] = useState<{ at: string; content: string } | null>(null);
	const sheet = data.sheets[active];
	if (!sheet) return null;
	const pixels = sheet.widths.map(width => Math.round(width * 7 + 5));
	return (
		<div className="flex h-full min-h-0 flex-col bg-white text-[#1f2933]">
			<div className="flex h-8 shrink-0 items-center gap-3 border-b border-neutral-200 bg-neutral-50 px-3 text-xs text-neutral-500">
				<span className="w-12 shrink-0 font-medium tabular-nums">{picked?.at ?? ''}</span><span className="truncate" data-office-formula>{picked?.content ?? ''}</span>
			</div>
			<div className="min-h-0 flex-1 overflow-auto" key={active}>
				<table className="table-fixed border-separate border-spacing-0 text-[13px]" style={{ width: 44 + pixels.reduce((a, b) => a + b, 0) }}>
					<colgroup><col style={{ width: 44 }} />{pixels.map((width, i) => <col key={i} style={{ width }} />)}</colgroup>
					<thead><tr>
						<th className="sticky top-0 left-0 z-20 border-r border-b border-neutral-200 bg-neutral-50" />
						{pixels.map((_, i) => <th key={i} className="sticky top-0 z-10 h-6 border-r border-b border-neutral-200 bg-neutral-50 text-xs font-normal text-neutral-500">{column(i)}</th>)}
					</tr></thead>
					<tbody>{sheet.rows.map((row, r) => (
						<tr key={r} style={{ height: row.height * 4 / 3 }}>
							<th className="sticky left-0 z-10 border-r border-b border-neutral-200 bg-neutral-50 text-xs font-normal text-neutral-500 tabular-nums">{r + 1}</th>
							{row.cells.map((cell, c) => {
								if (cell?.merged) return null;
								const look = cell ? data.looks[cell.style ?? 0] : undefined;
								const align = look?.align === 'center' ? 'center' : look?.align === 'right' || (!look?.align && cell?.number) ? 'right' : 'left';
								const at = `${column(c)}${r + 1}`;
								return (
									<td
										key={c} rowSpan={cell?.merge?.rows} colSpan={cell?.merge?.columns}
										onClick={() => setPicked({ at, content: cell?.formula ?? cell?.text ?? '' })}
										className={cn('border-r border-b border-neutral-200/80 px-1.5', look?.wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'max-w-0 overflow-visible whitespace-nowrap', cell?.error && 'text-red-600', picked?.at === at && 'outline-2 -outline-offset-2 outline-neutral-500')}
										style={{ textAlign: align, fontWeight: look?.bold ? 600 : undefined, fontStyle: look?.italic ? 'italic' : undefined, color: cell?.error ? undefined : look?.color, background: look?.fill ?? undefined, fontSize: look && look.size !== 11 ? look.size * 1.2 : undefined, borderTop: look?.top ? `1px solid ${look.top}` : undefined }}
									>{cell?.text}</td>
								);
							})}
						</tr>
					))}</tbody>
				</table>
				{(sheet.total.rows > sheet.rows.length || sheet.total.columns > sheet.widths.length) && <p className="p-3 text-xs text-neutral-500">{t('officeFile.moreRows', { rows: sheet.rows.length, total: sheet.total.rows })}</p>}
				{sheet.charts.length > 0 && <div className="sticky left-0 flex flex-wrap gap-4 p-4">{sheet.charts.map((chart, i) => <div key={i} className="h-[270px] w-[480px] max-w-full border border-neutral-200 bg-white p-2"><OfficeChartView chart={chart} width={460} height={250} size={11} /></div>)}</div>}
			</div>
			<div role="tablist" className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-neutral-200 bg-neutral-50 px-2">
				{data.sheets.map((item, i) => <button key={item.name} type="button" role="tab" aria-selected={i === active} onClick={() => { setActive(i); setPicked(null); }} className={cn('h-6.5 shrink-0 cursor-pointer rounded-md px-2.5 text-xs text-neutral-600 transition-colors hover:bg-neutral-200/60', i === active && 'bg-white font-medium text-neutral-900 shadow-sm hover:bg-white')}>{item.name}</button>)}
			</div>
		</div>
	);
}
