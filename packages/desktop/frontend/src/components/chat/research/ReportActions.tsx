import { FileDown } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { saveReport } from '@/lib/exportConversationAction';

/** Saves a finished report as a Word document, on this computer and without the model. */
export function ReportActions({ text }: { text: string }) {
	const { t } = useTranslation();
	const [saving, setSaving] = useState(false);
	return (
		<Button variant="outline" size="sm" className="mt-1 self-start" disabled={saving} data-testid="save-report"
			onClick={() => { setSaving(true); void saveReport(text).finally(() => setSaving(false)); }}>
			<FileDown className="size-4" />{t('research.saveWord')}
		</Button>
	);
}
