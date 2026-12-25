// Provider catalogue for Settings → Custom models: labels, icons and lookup helpers.
import { AudioWaveform, Box, CircleDot, Cloud, CloudDrizzle, Cpu, Flame, Gauge, Layers, Microchip, Moon, Mountain, Rocket, Shuffle, Smartphone, Sparkles, SquareTerminal, Users, Waves, Wind, Zap } from 'lucide-react';

import { PROVIDER_PRESETS, type ProviderPreset } from '../../../../../../core/src/provider-presets.js';
import { PROVIDER_ICONS } from '@/lib/providerIcons';

export interface ProviderDef extends ProviderPreset {
	icon: typeof Box;
	color: string;
}

const PROVIDER_PRESENTATION: Record<string, Pick<ProviderDef, 'icon' | 'color'>> = {
	openai: { icon: Box, color: 'bg-neutral-800 text-white' },
	deepseek: { icon: Waves, color: 'bg-blue-500 text-white' },
	'minimax-cn': { icon: AudioWaveform, color: 'bg-rose-500 text-white' },
	'minimax-global': { icon: AudioWaveform, color: 'bg-rose-400 text-white' },
	bigmodel: { icon: Zap, color: 'bg-sky-500 text-white' },
	dashscope: { icon: Cloud, color: 'bg-orange-500 text-white' },
	mimo: { icon: Smartphone, color: 'bg-stone-500 text-white' },
	siliconflow: { icon: Layers, color: 'bg-violet-500 text-white' },
	zai: { icon: Zap, color: 'bg-zinc-800 text-white' },
	openrouter: { icon: Shuffle, color: 'bg-blue-600 text-white' },
	'kimi-cn': { icon: Moon, color: 'bg-neutral-800 text-white' },
	'kimi-global': { icon: Moon, color: 'bg-neutral-700 text-white' },
	hunyuan: { icon: CloudDrizzle, color: 'bg-cyan-500 text-white' },
	ppio: { icon: CircleDot, color: 'bg-emerald-500 text-white' },
	// xAI / 阶跃星辰使用 providerIcons.ts 里的品牌图，以下为无品牌图时的兜底样式。
	stepfun: { icon: Sparkles, color: 'bg-indigo-500 text-white' },
	'stepfun-global': { icon: Sparkles, color: 'bg-indigo-400 text-white' },
	qianfan: { icon: Cloud, color: 'bg-blue-600 text-white' },
	spark: { icon: Flame, color: 'bg-sky-600 text-white' },
	baichuan: { icon: Mountain, color: 'bg-amber-600 text-white' },
	sensenova: { icon: Sparkles, color: 'bg-purple-600 text-white' },
	xai: { icon: Box, color: 'bg-neutral-900 text-white' },
	mistral: { icon: Wind, color: 'bg-orange-500 text-white' },
	groq: { icon: Gauge, color: 'bg-orange-600 text-white' },
	together: { icon: Users, color: 'bg-blue-700 text-white' },
	fireworks: { icon: Rocket, color: 'bg-violet-700 text-white' },
	cerebras: { icon: Cpu, color: 'bg-orange-700 text-white' },
	nvidia: { icon: Microchip, color: 'bg-lime-600 text-white' },
	cloudflare: { icon: Cloud, color: 'bg-orange-500 text-white' },
	google: { icon: Box, color: 'bg-blue-500 text-white' },
	anthropic: { icon: Box, color: 'bg-orange-600 text-white' },
	ollama: { icon: SquareTerminal, color: 'bg-stone-700 text-white' },
	custom: { icon: Box, color: 'bg-foreground text-background' },
};

export function buildProviders(t: (key: string) => string): ProviderDef[] {
	return PROVIDER_PRESETS.map((p) => ({
		...p,
		...PROVIDER_PRESENTATION[p.key],
		label: p.labelKey ? t(p.labelKey) : p.label,
	}));
}

export interface ModelItem {
	id: string;
	provider: string;
	label: string;
	model: string;
	baseURL: string;
	protocol?: string;
	enabled: boolean;
	apiKeySet: boolean;
	localOnly?: boolean;
	/** apiKey 明文（仅云端下发，用于同步本地镜像；展示层不回显） */
	apiKey?: string;
	/** 视觉输入能力：true/false 强制开关；null = 按模型名自动判断 */
	vision?: boolean | null;
	/** 内置官方模型：不在设置界面展示，但需同步到本地镜像供 core 运行时使用 */
	isOfficial?: boolean;
}

/** A saved provider the presets no longer list is edited as a custom endpoint, never as another provider. */
export function unlistedProvider(item: ModelItem): ProviderDef {
	return { key: item.provider, label: item.label || item.provider, baseURL: item.baseURL, defaultModel: '', protocol: 'openai_chat', editableBaseURL: true, icon: Box, color: 'bg-foreground text-background' };
}

/** Host shown for an endpoint the person typed; the raw text when it is not a URL. */
export function endpointHost(baseURL: string): string {
	try { return new URL(baseURL).host; } catch { return baseURL; }
}

export function ProviderIcon({ p, size = 'size-7' }: { p: ProviderDef; size?: string }) {
	const src = PROVIDER_ICONS[p.key];
	if (src) {
		// 官方品牌图：白底圆角方块，logo 原色
		return (
			<span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-white ${size}`}>
				<img src={src} alt="" className="size-[72%] object-contain" draggable={false} />
			</span>
		);
	}
	const Icon = p.icon;
	return (
		<span className={`flex shrink-0 items-center justify-center rounded-md ${size} ${p.color}`}>
			<Icon className="size-[58%]" />
		</span>
	);
}
