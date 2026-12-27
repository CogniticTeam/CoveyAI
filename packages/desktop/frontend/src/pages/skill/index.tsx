import { FolderUp } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { Discover } from './Discover';
import { Installed } from './Installed';
import { skillApi } from '@/api';
import { ApiError } from '@/api/client';
import { Button } from '@/components/ui/button.tsx';
import { Spinner } from '@/components/ui/spinner.tsx';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { useSkillHubs } from '@/hooks/useSkillHubs.ts';
import { useSkills } from '@/hooks/useSkills.ts';
import { useTranslation } from '@/i18n/useI18n';


/** The address of the library. No hub may use it as its id. */
const INSTALLED = 'installed';
/** The source looked at last, so the page opens where the reader left it. */
const LAST_SOURCE = 'covey:skill-source';

const folderDialog = () => (window as unknown as { toraWindow?: { openFolderDialog?: () => Promise<string | null> } }).toraWindow?.openFolderDialog;

/** Skills: find them in one of the sources, or look after the ones already installed. */
export function SkillHubPage() {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { hubId } = useParams<{ hubId?: string }>();
	const hubs = useSkillHubs();
	const library = useSkills();
	const [importing, setImporting] = useState(false);
	const showInstalled = hubId === INSTALLED;

	const importLocal = async () => {
		const path = await folderDialog()?.();
		if (!path) return;
		setImporting(true);
		try {
			await skillApi.importLocal(path);
			await library.refetch();
			navigate(`/skill/${INSTALLED}`);
		} catch (error) {
			// The client has already said what went wrong.
			if (!(error instanceof ApiError)) toast.error(t('common.error'));
		} finally {
			setImporting(false);
		}
	};

	const known = hubs.hubs.some((hub) => hub.hub_id === hubId);
	if (known && hubId) localStorage.setItem(LAST_SOURCE, hubId);
	// No source in the address, or one that is no longer offered.
	if (!showInstalled && !known && hubs.hubs.length > 0) {
		const last = localStorage.getItem(LAST_SOURCE);
		const target = hubs.hubs.find((hub) => hub.hub_id === last) ?? hubs.hubs[0];
		return <Navigate to={`/skill/${target.hub_id}`} replace />;
	}

	return (
		<div className="flex size-full p-2">
			<main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card shadow-panel">
				{/* Only this strip drags the window; what can be clicked opts out. */}
				<header data-window-drag-region className="app-drag flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 px-6 pt-5 pb-4">
					<h1 className="covey-page-title">{t('common.skill-hub')}</h1>
					<Tabs value={showInstalled ? INSTALLED : 'discover'} onValueChange={(value) => navigate(value === INSTALLED ? `/skill/${INSTALLED}` : '/skill')} className="app-no-drag">
						<TabsList>
							<TabsTrigger value="discover">{t('skill.discover')}</TabsTrigger>
							<TabsTrigger value={INSTALLED}>
								{t('skill.installed')}
								{library.skills.length > 0 && <span className="text-xs font-normal tabular-nums text-text-tertiary">{library.skills.length}</span>}
							</TabsTrigger>
						</TabsList>
					</Tabs>
					{folderDialog() && (
						<Button variant="outline" size="sm" className="app-no-drag ms-auto" disabled={importing} onClick={() => void importLocal()}>
							{importing ? <Spinner /> : <FolderUp />}
							{t('panel.skill.importLocal')}
						</Button>
					)}
				</header>
				{showInstalled ? <Installed library={library} onBrowse={() => navigate('/skill')} /> : <Discover hubId={known ? hubId : undefined} hubs={hubs} library={library} />}
			</main>
		</div>
	);
}
