/**
 * 语音输入（Electron 桌面端专属）：
 *   · 麦克风按钮 — 点击开始录音，再次点击结束并转写，结果注入输入框；
 *   · 按住快捷键说话（默认 macOS ⌥Space，其他系统 Ctrl+Alt+Space，可在设置里改）——
 *     松开即转写；按住期间不会因静音自动停止。只在 Covey 窗口有焦点时生效；
 *   · 录音中输入框显示实时波纹 — AnalyserNode 取 RMS 电平驱动柱条起伏；
 *   · 转写走 DeepSeek 语音转文字（主进程编码 WAV 后经 Covey 服务端转发；失败回退智谱 GLM-ASR）。
 *
 * 纯浏览器环境（无 window.toraVoice 桥）整个组件不渲染——语音依赖
 * 主进程转发，浏览器里没有这条链路。
 */
import { Loader2, Mic, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n/useI18n.ts';
import { isForComposer } from '@/lib/conversationScope';
import { matchesPushToTalk, releasesPushToTalk, usePushToTalk } from '@/lib/pushToTalk';
import { acceleratorLabel } from '@/lib/quickAccess';
import { cn } from '@/lib/utils';

/** preload.cjs 经 contextBridge 暴露的语音桥（仅桌面端存在）。 */
interface VoiceBridge {
	status: () => Promise<{ installed: boolean }>;
	transcribe: (samples: Float32Array) => Promise<string>;
}

const platformOf = () => (window as unknown as { toraWindow?: { platform?: string } }).toraWindow?.platform ?? 'darwin';

function getVoiceBridge(): VoiceBridge | null {
	return (window as unknown as { toraVoice?: VoiceBridge }).toraVoice ?? null;
}

/** 录音会话：持有媒体流 / 音频上下文 / 采样块，stop() 时统一回收。 */
interface RecordingSession {
	stream: MediaStream;
	ctx: AudioContext;
	analyser: AnalyserNode;
	chunks: Float32Array[];
	stop: () => void;
}

type Phase = 'idle' | 'recording' | 'transcribing';

interface VoiceRecorderProps {
	disabled?: boolean;
	/** 转写完成、有文本时回调（把文本注入输入框）。 */
	onTranscript: (text: string) => void;
	/** 录音/转写期间置 true（父级用来禁用文字输入）。 */
	onBusyChange?: (busy: boolean) => void;
	/** 仅在实际采集声音时触发，用来显示输入框级别的波纹。 */
	onRecordingChange?: (recording: boolean) => void;
	/** 每帧回传归一化音量；由父组件直接驱动整条输入框的波纹。 */
	onAudioLevelChange?: (level: number) => void;
	/** 是否响应按住说话快捷键；同屏有多个麦克风时只让主输入框的那个响应。 */
	pushToTalk?: boolean;
	className?: string;
}

/** 连续静音多久自动停止录音。 */
const SILENCE_STOP_MS = 2000;
/** 16kHz RMS 高于此值视为「在说话」。 */
const VOICE_RMS_THRESHOLD = 0.045;

export function VoiceRecorder({
	disabled,
	onTranscript,
	onBusyChange,
	onRecordingChange,
	onAudioLevelChange,
	pushToTalk: pushToTalkEnabled = true,
	className,
}: VoiceRecorderProps) {
	const { t, i18n } = useTranslation();
	const bridge = useRef<VoiceBridge | null>(null);
	// 桥是否存在只在挂载时判定一次：桌面端壳层预置桥，浏览器里永远没有
	const [supported] = useState(() => getVoiceBridge() !== null);
	// 转写失败信息（非阻塞，挂在麦克风按钮 tooltip 下方的 toast 语义）
	const [error, setError] = useState<string | null>(null);

	const [phase, setPhase] = useState<Phase>('idle');
	const phaseRef = useRef<Phase>('idle');
	phaseRef.current = phase;
	const [platform] = useState(platformOf);
	const pushToTalk = usePushToTalk(platform);
	// 按住说话：按下时 true，松开（或窗口失焦）时 false
	const holdRef = useRef(false);
	const [holding, setHolding] = useState(false);

	const sessionRef = useRef<RecordingSession | null>(null);
	const rafRef = useRef(0);
	// 静音自动停止：连续 SILENCE_STOP_MS 没有声压 → 自动结束录音
	const lastVoiceAtRef = useRef(0);
	const spokeRef = useRef(false);
	// animateBars 循环里触发 finishRecording 用（避免 useCallback 循环依赖）
	const finishRef = useRef<() => void>(() => {});

	useEffect(() => {
		onBusyChange?.(phase !== 'idle');
		onRecordingChange?.(phase === 'recording');
		if (phase !== 'recording') onAudioLevelChange?.(0);
	}, [phase, onBusyChange, onRecordingChange, onAudioLevelChange]);

	useEffect(() => {
		if (!supported) return;
		bridge.current = getVoiceBridge();
		return () => {
			// 卸载时丢弃录音会话（组件随输入框销毁的场景）
			sessionRef.current?.stop();
			sessionRef.current = null;
			cancelAnimationFrame(rafRef.current);
		};
	}, [supported]);

	/** 用 AnalyserNode 的 RMS 电平驱动父级输入框的整条波纹（不触发 React 重渲染）。 */
	const animateBars = useCallback(function animateBarsLoop() {
		const session = sessionRef.current;
		if (!session) return;
		const data = new Uint8Array(session.analyser.frequencyBinCount);
		session.analyser.getByteTimeDomainData(data);
		let sum = 0;
		for (let i = 0; i < data.length; i++) {
			const v = (data[i] - 128) / 128;
			sum += v * v;
		}
		// RMS → 0..1，放大并限幅；安静时保留最小起伏
		const rms = Math.sqrt(sum / data.length);
		const level = Math.min(1, Math.max(0.08, rms * 6));
		// ---- 静音自动停止：连续 2s 没声 → 结束录音（说过话才转写）；按住说话时由松开决定 ----
		if (!holdRef.current) {
			const now = performance.now();
			if (rms > VOICE_RMS_THRESHOLD) {
				lastVoiceAtRef.current = now;
				spokeRef.current = true;
			} else if (now - lastVoiceAtRef.current >= SILENCE_STOP_MS) {
				if (spokeRef.current) {
					finishRef.current(); // 有过人声 → finishRecording 负责 stop/清理/转写
				} else {
					// 从头到尾都没出声 → 静默丢弃，不浪费一次 API 调用
					sessionRef.current = null;
					cancelAnimationFrame(rafRef.current);
					session.stop();
					setPhase('idle');
				}
				return;
			}
		}
		onAudioLevelChange?.(level);
		rafRef.current = requestAnimationFrame(animateBarsLoop);
	}, [onAudioLevelChange]);

	/** 结束录音 → 合并采样 → IPC 转写（主进程走 DeepSeek，失败回退智谱）→ 注入输入框。 */
	const finishRecording = useCallback(async () => {
		const session = sessionRef.current;
		sessionRef.current = null;
		cancelAnimationFrame(rafRef.current);
		if (!session) return;
		session.stop();
		setPhase('transcribing');
		try {
			const total = session.chunks.reduce((n, c) => n + c.length, 0);
			let text = '';
			// 短于 0.3s 视为误触，不打扰后端
			if (total > 16000 * 0.3) {
				const merged = new Float32Array(total);
				let off = 0;
				for (const c of session.chunks) {
					merged.set(c, off);
					off += c.length;
				}
				text = (await bridge.current?.transcribe(merged)) ?? '';
			}
			if (text) onTranscript(text);
			setError(null);
		} catch (e) {
			console.error('[voice] transcribe failed', e);
			// The recogniser words its failures in Chinese, wrapped in an English prefix by the bridge.
			setError(i18n.language.startsWith('zh') && e instanceof Error ? e.message : t('voice.transcribeFailed'));
		} finally {
			setPhase('idle');
		}
	}, [onTranscript, t, i18n]);

	useEffect(() => {
		finishRef.current = () => void finishRecording();
	}, [finishRecording]);

	const startRecording = useCallback(async () => {
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
			});
			const ctx = new AudioContext({ sampleRate: 16000 });
			const source = ctx.createMediaStreamSource(stream);
			const analyser = ctx.createAnalyser();
			analyser.fftSize = 256;
			source.connect(analyser);
			// ScriptProcessor 虽已标记废弃，但 Chromium 里零依赖采集最省事；
			// connect(destination) 是它运转的必要条件（空增益节点代收）。
			const proc = ctx.createScriptProcessor(4096, 1, 1);
			const chunks: Float32Array[] = [];
			proc.onaudioprocess = (e) => {
				chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
			};
			const sink = ctx.createGain();
			sink.gain.value = 0;
			source.connect(proc);
			proc.connect(sink);
			sink.connect(ctx.destination);

			sessionRef.current = {
				stream,
				ctx,
				analyser,
				chunks,
				stop: () => {
					stream.getTracks().forEach((tr) => tr.stop());
					proc.disconnect();
					source.disconnect();
					void ctx.close();
				},
			};
			const now = performance.now();
			lastVoiceAtRef.current = now;
			spokeRef.current = false;
			setPhase('recording');
			rafRef.current = requestAnimationFrame(animateBars);
			return true;
		} catch {
			// NotAllowedError 等都归为「麦克风不可用」
			console.error('[voice] getUserMedia failed');
			alert(t('voice.micDenied'));
			return false;
		}
	}, [animateBars, t]);

	/** 点麦克风：开始/结束录音。Key 未配置时主进程 status 会返回 installed=false。 */
	const handleMicClick = useCallback(async () => {
		if (disabled || !bridge.current) return;
		if (phase === 'recording') {
			void finishRecording();
			return;
		}
		if (phase !== 'idle') return;
		try {
			const st = await bridge.current.status();
			if (!st.installed) {
				setError(t('voice.keyMissing'));
				return;
			}
			void startRecording();
		} catch (e) {
			console.error('[voice] status failed', e);
		}
	}, [disabled, phase, finishRecording, startRecording, t]);

	/** 按住快捷键：开始录音；在麦克风就绪前就松开的话，就绪后立即结束（过短会被丢弃）。 */
	const beginHold = useCallback(async () => {
		if (!bridge.current || phaseRef.current !== 'idle') return;
		holdRef.current = true;
		setHolding(true);
		try {
			const st = await bridge.current.status();
			if (!st.installed) {
				setError(t('voice.keyMissing'));
				holdRef.current = false;
				setHolding(false);
				return;
			}
		} catch (e) {
			console.error('[voice] status failed', e);
			holdRef.current = false;
			setHolding(false);
			return;
		}
		if (!holdRef.current) { setHolding(false); return; }
		const started = await startRecording();
		if (started && !holdRef.current) void finishRecording();
		if (!started) { holdRef.current = false; setHolding(false); }
	}, [finishRecording, startRecording, t]);

	const placeRef = useRef<HTMLButtonElement>(null);
	const endHold = useCallback(() => {
		if (!holdRef.current) return;
		holdRef.current = false;
		setHolding(false);
		if (sessionRef.current) void finishRecording();
	}, [finishRecording]);

	useEffect(() => {
		if (!supported || !pushToTalkEnabled || !pushToTalk.enabled || disabled) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || !matchesPushToTalk(event, pushToTalk.shortcut, platform) || !isForComposer(placeRef.current)) return;
			// 吞掉按键本身（例如 ⌥Space 会在输入框里打出不换行空格）
			event.preventDefault();
			if (event.repeat || holdRef.current) return;
			void beginHold();
		};
		const onKeyUp = (event: KeyboardEvent) => {
			if (holdRef.current && releasesPushToTalk(event, pushToTalk.shortcut, platform)) {
				event.preventDefault();
				endHold();
			}
		};
		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('keyup', onKeyUp);
		window.addEventListener('blur', endHold);
		return () => {
			window.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('keyup', onKeyUp);
			window.removeEventListener('blur', endHold);
		};
	}, [supported, pushToTalkEnabled, pushToTalk.enabled, pushToTalk.shortcut, platform, disabled, beginHold, endHold]);

	if (!supported) return null;

	const isRecording = phase === 'recording';
	const holdKeys = pushToTalkEnabled && pushToTalk.enabled ? acceleratorLabel(pushToTalk.shortcut, platform).join(platform === 'darwin' ? '' : '+') : '';
	const idleLabel = holdKeys ? t('voice.micTooltipHold', { keys: holdKeys }) : t('voice.micTooltip');
	const recordingLabel = holding ? t('voice.listeningHold') : t('voice.listening');

	return (
		<>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						ref={placeRef}
						type="button"
						variant="ghost"
						size="icon-lg"
						aria-label={isRecording ? recordingLabel : phase === 'transcribing' ? t('voice.transcribing') : idleLabel}
						data-voice-phase={phase}
						data-voice-hold={holding ? '' : undefined}
						onClick={handleMicClick}
						disabled={disabled || phase === 'transcribing'}
						className={cn(
							'shrink-0 rounded-rect',
							isRecording && 'bg-destructive-soft text-destructive hover:bg-destructive-soft hover:text-destructive',
							className,
						)}
					>
						{phase === 'transcribing' ? (
							<Loader2 className="size-4 animate-spin" />
						) : isRecording ? (
							<Square className="size-3 fill-current" aria-label={recordingLabel} />
						) : (
							<Mic className="size-4" />
						)}
					</Button>
				</TooltipTrigger>
				<TooltipContent>
					{isRecording ? recordingLabel : phase === 'transcribing' ? t('voice.transcribing') : idleLabel}
				</TooltipContent>
			</Tooltip>

			{/* 转写失败提示（点一下消失） */}
			{error && (
				<button
					type="button"
					onClick={() => setError(null)}
					className="max-w-56 truncate rounded-rect-sm bg-destructive-soft px-3 py-1 text-xs text-destructive"
					title={error}
				>
					{error}
				</button>
			)}
		</>
	);
}
