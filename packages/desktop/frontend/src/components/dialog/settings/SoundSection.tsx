// Settings → General: system message notifications and notification sounds.
import { useEffect, useRef, useState } from 'react';

import { Row } from './shared';
import { Button } from '@/components/ui/button';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';
import {
	clearCustomSound,
	getCustomSound,
	loadSoundSettings,
	previewSound,
	saveCustomSound,
	saveSoundSettings,
	type SoundKind,
	type SoundSettings,
} from '@/lib/sound';
import { setSystemMessageNotificationsEnabled, systemMessageNotificationsEnabled } from '@/lib/systemNotifications';


/**
 * 系统通知总开关：任务完成、失败、需要你处理时发系统通知（主进程按平台用最高优先级）。
 * 关掉后一条都不发；提示音另有自己的开关。
 */
export function SystemNotificationSection() {
	const { t } = useTranslation();
	const [enabled, setEnabled] = useState(systemMessageNotificationsEnabled);
	const hasBridge = !!(window as { toraWindow?: { setTaskNotificationsEnabled?: unknown } }).toraWindow?.setTaskNotificationsEnabled;
	if (!hasBridge) return null;
	return (
		<Row title={t('settings.general.systemNotifications.title')}>
			<Switch
				size="sm"
				aria-label={t('settings.general.systemNotifications.title')}
				checked={enabled}
				onCheckedChange={(value) => {
					setEnabled(value);
					setSystemMessageNotificationsEnabled(value);
				}}
			/>
		</Row>
	);
}

/** 自定义音效文件大小上限：音效不需要高保真，10MB 足够宽松。 */
const SOUND_FILE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * 提示音设置（自包含：配置写 localStorage、自定义音频写 IndexedDB，
 * 不并入 runtime state —— 与高级板块同理，各自的存储路径不同）。
 * 配置结构见 lib/sound.ts；「试听」绕过开关与防抖，按当前表单值直接播。
 */
export function SoundDetails() {
	const { t } = useTranslation();
	const [s, setS] = useState<SoundSettings>(() => loadSoundSettings());
	const [customName, setCustomName] = useState<string | null>(null);
	const [fileErr, setFileErr] = useState<string | null>(null);
	const fileRef = useRef<HTMLInputElement>(null);

	// 挂载时读取已存的自定义音效文件名（IndexedDB 是异步的，只能后置填充）
	useEffect(() => {
		let alive = true;
		void getCustomSound().then((rec) => {
			if (alive) setCustomName(rec?.name ?? null);
		});
		return () => {
			alive = false;
		};
	}, []);

	// 每个事件的开关在「提醒细分」里改；这里合并到最新存储上，避免把那边的改动写回旧值。
	function update(patch: Partial<SoundSettings>) {
		const next = { ...loadSoundSettings(), ...patch };
		saveSoundSettings(next);
		setS(next);
	}

	async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
		const file = e.target.files?.[0];
		e.target.value = '';
		if (!file) return;
		if (file.size > SOUND_FILE_MAX_BYTES) {
			setFileErr(t('settings.general.sound.tooLarge'));
			return;
		}
		setFileErr(null);
		try {
			await saveCustomSound(file);
			setCustomName(file.name);
			update({ kind: 'custom' });
		} catch {
			setFileErr(t('settings.general.sound.saveFailed'));
		}
	}

	async function onClearCustom() {
		try {
			await clearCustomSound();
		} catch {
			// 删不掉也无碍：切回内置音效，遗留记录下次覆盖。
		}
		setCustomName(null);
		if (s.kind === 'custom') update({ kind: 'ding' });
	}

	// Keep the saved volume selectable (the default is 60%), or the trigger shows nothing.
	const volumeOptions = [...new Set([0.25, 0.5, 0.75, 1, s.volume])].sort((a, b) => a - b)
		.map(value => ({ value: String(value), label: `${Math.round(value * 100)}%` }));

	const kindLabels: Record<SoundKind, string> = {
		ding: t('settings.general.sound.kindDing'),
		crisp: t('settings.general.sound.kindCrisp'),
		soft: t('settings.general.sound.kindSoft'),
		custom: t('settings.general.sound.kindCustom'),
	};

	return (
		<>
			{/* Which sound and how loud: folded with the other alert details. */}
			<Row title={t('settings.general.sound.kindTitle')}>
				<DropdownSelect
					className="w-28"
					aria-label={t('settings.general.sound.kindTitle')}
					value={s.kind}
					onChange={(v) => update({ kind: v as SoundKind })}
					options={(Object.keys(kindLabels) as SoundKind[]).map((k) => ({ value: k, label: kindLabels[k] }))}
				/>
				<Button variant="outline" size="sm" onClick={() => previewSound()}>
					{t('settings.general.sound.preview')}
				</Button>
			</Row>
			{s.kind === 'custom' && (
				<Row title={t('settings.general.sound.customTitle')}>
					{customName && (
						<span className="max-w-44 truncate text-xs text-muted-foreground" title={customName}>
							{customName}
						</span>
					)}
					<input ref={fileRef} type="file" accept="audio/*" className="hidden" onChange={(e) => void onPickFile(e)} />
					<Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
						{t('settings.general.sound.customChoose')}
					</Button>
					{customName && (
						<Button variant="ghost" size="sm" onClick={() => void onClearCustom()}>
							{t('settings.general.sound.customClear')}
						</Button>
					)}
				</Row>
			)}
			{fileErr && <div className="py-1 text-xs text-destructive">{fileErr}</div>}
			<Row title={t('settings.general.sound.volumeTitle')}>
				<DropdownSelect
					className="w-28"
					aria-label={t('settings.general.sound.volumeTitle')}
					value={String(s.volume)}
					onChange={(v) => update({ volume: Number(v) })}
					options={volumeOptions}
				/>
			</Row>
		</>
	);
}

/** Master switch for alert sounds. */
export function SoundToggle() {
	const { t } = useTranslation();
	const [enabled, setEnabled] = useState(() => loadSoundSettings().enabled);
	return (
		<Row title={t('settings.general.sound.title')}>
			<Switch size="sm" aria-label={t('settings.general.sound.title')} checked={enabled} onCheckedChange={(v) => {
				saveSoundSettings({ ...loadSoundSettings(), enabled: v });
				setEnabled(v);
			}} />
		</Row>
	);
}
