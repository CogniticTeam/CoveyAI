#!/usr/bin/env node
// Build a self-contained listening page for the notification sounds:
// every cue of every timbre (with its waveform), plus the old real-time
// synth for an A/B comparison. Audio is embedded as MP3 so the page also
// plays in Safari and on phones.
//
//   node scripts/sounds/preview.mjs [out.html]
//
// Default output: <system temp>/covey-sounds-preview.html. Needs ffmpeg.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SOUNDS = join(HERE, '..', '..', 'public', 'sounds');
const out = resolve(process.argv[2] ?? join(tmpdir(), 'covey-sounds-preview.html'));

const KINDS = [
	['ding', '叮', '玻璃'],
	['crisp', '清脆', '木质'],
	['soft', '柔和', '毛毡'],
];
const CUES = [
	['reply_done', '回复完成', 'A5 → D6，上行落在主音', '已接入'],
	['need_confirm', '需要你处理', 'B5 · B5，同音两下', '已接入'],
	['error', '出错', 'D5 → B4，下行、更暗', '已接入'],
	['send', '发送', 'D6 单下轻敲', '就绪，未接触发点'],
];
const BARS = 48;

function decode(file) {
	const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', '8000', '-']);
	return new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
}

function peaks(samples, total) {
	// Bars cover the longest cue so short cues look short.
	const per = Math.ceil(total / BARS);
	const out = [];
	for (let b = 0; b < BARS; b += 1) {
		let p = 0;
		for (let i = b * per; i < Math.min(samples.length, (b + 1) * per); i += 1) p = Math.max(p, Math.abs(samples[i]));
		out.push(p);
	}
	return out;
}

const decoded = {};
for (const [kind] of KINDS) for (const [cue] of CUES) decoded[`${kind}-${cue}`] = decode(join(SOUNDS, `${kind}-${cue}.ogg`));
const longest = Math.max(...Object.values(decoded).map((s) => s.length));
const maxPeak = Math.max(...Object.values(decoded).flatMap((s) => peaks(s, longest)));

const sounds = {};
for (const key of Object.keys(decoded)) {
	const mp3 = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', join(SOUNDS, `${key}.ogg`), '-c:a', 'libmp3lame', '-b:a', '160k', '-f', 'mp3', '-']);
	sounds[key] = {
		src: `data:audio/mpeg;base64,${mp3.toString('base64')}`,
		ms: Math.round((decoded[key].length / 8000) * 1000),
		bars: peaks(decoded[key], longest).map((p) => Math.round((p / maxPeak) * 100)),
	};
}

const legacy = readFileSync(join(HERE, 'legacy-synth.js'), 'utf8');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Covey 提示音试听</title>
<meta name="claude:search" content="A listening board for a desktop app's notification sounds. Each sound has a play button and a small waveform, arranged as a grid of three timbres by four cues, with a volume slider and a row that plays the previous sounds for comparison. Light aluminium page with black type and an orange accent.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&display=swap">
<style>
:root{color-scheme:light dark;--bg:light-dark(#e9eaec,#141517);--card:light-dark(#fff,#1e2023);--ink:light-dark(#111,#eceef1);--mute:light-dark(#5b6068,#9aa0a8);--line:light-dark(#d3d5d9,#2c2f33);--acc:#ff4f00}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Geist,"PingFang SC","Hiragino Sans GB",system-ui,sans-serif;overflow-x:clip}
main{max-width:1240px;margin:0 auto;padding:40px 20px 64px}
h1{font-size:clamp(32px,5vw,48px);line-height:1.05;font-weight:600;margin:0 0 10px}
h2{font-size:20px;margin:44px 0 6px;font-weight:600}
p{margin:0;color:var(--mute);max-width:68ch}
.bar{display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;margin:26px 0 8px}
label{display:flex;gap:12px;align-items:center;font-weight:500}
input[type=range]{width:220px;accent-color:var(--acc);height:44px}
button{font:inherit;color:inherit;cursor:pointer}
button:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
.seq{background:var(--ink);color:var(--bg);border:0;border-radius:10px;padding:0 18px;min-height:44px;font-weight:500}
.grid{display:grid;grid-template-columns:minmax(0,170px) repeat(3,minmax(0,1fr));gap:10px;margin-top:18px}
.head{font-weight:600;align-self:end;padding:0 4px 2px}
.head small,.cue small{display:block;font-weight:400;color:var(--mute);font-size:13px}
.cue{padding:10px 4px;font-weight:600;align-self:center}
.cue .tag{display:inline-block;margin-top:4px;font-size:13px;font-weight:500;color:var(--mute)}
.cue .tag.on{color:var(--acc)}
.play{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;text-align:left;display:grid;gap:8px;min-height:88px}
.play:hover{border-color:var(--ink)}
.play.now{border-color:var(--acc);box-shadow:0 0 0 1px var(--acc)}
.wave{display:flex;align-items:center;gap:1px;height:40px}
.wave i{flex:1;background:var(--ink);border-radius:1px;min-height:1px;opacity:.85}
.play.now .wave i{background:var(--acc);opacity:1}
.meta{font-size:13px;color:var(--mute);display:flex;justify-content:space-between}
.old{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px}
.old button{background:var(--card);border:1px solid var(--line);border-radius:12px;min-height:44px;padding:0 18px}
.notes{margin-top:44px;display:grid;gap:8px}
@media(max-width:700px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}.cue{grid-column:1/-1;padding-bottom:0}.head.first{display:none}.play{min-height:76px;padding:10px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
</head>
<body>
<main>
<h1>Covey 提示音试听</h1>
<p>三种音色（设置里的「叮 / 清脆 / 柔和」）各一套提示，同一调式，靠音高和节奏区分。点格子试听；音量默认 60%，和应用里的默认值一致。</p>
<div class="bar">
<label for="vol">音量 <input id="vol" type="range" min="0" max="100" value="60"> <span id="volv">60%</span></label>
<button class="seq" id="seq" type="button">按顺序连播当前列</button>
</div>
<div class="grid" id="grid"></div>
<h2>旧版对照</h2>
<p>旧版是实时合成，回复完成和需要确认用的是同一个声音。</p>
<div class="old" id="old"></div>
<div class="notes">
<p>每个文件 2 到 8 KB（Ogg Opus），时长 170 到 570 毫秒；页面里为兼容 Safari 和手机转成了 MP3。</p>
<p>同一时刻只响一个：需要你处理 &gt; 出错 &gt; 回复完成 &gt; 发送，高优先级会让正在响的音 10 毫秒内淡出。</p>
</div>
</main>
<script>${legacy}</script>
<script>
{
const KINDS=${JSON.stringify(KINDS)};
const CUES=${JSON.stringify(CUES)};
const SOUNDS=${JSON.stringify(sounds)};
const grid=document.getElementById('grid');
const vol=document.getElementById('vol');
const volv=document.getElementById('volv');
let col='ding';
let audio=null;
const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
grid.innerHTML='<div class="head first"></div>'+KINDS.map(([k,n,t])=>'<div class="head">'+esc(n)+'<small>'+esc(t)+'</small></div>').join('')+
CUES.map(([c,n,d,s])=>'<div class="cue">'+esc(n)+'<small>'+esc(d)+'</small><span class="tag'+(s==='已接入'?' on':'')+'">'+esc(s)+'</span></div>'+
KINDS.map(([k,kn])=>{const x=SOUNDS[k+'-'+c];return '<button class="play" type="button" data-k="'+k+'" data-c="'+c+'" aria-label="'+esc(kn+' '+n)+'"><span class="wave">'+x.bars.map(b=>'<i style="height:'+Math.max(2,b)+'%"></i>').join('')+'</span><span class="meta"><span>'+esc(kn)+'</span><span>'+x.ms+' ms</span></span></button>'}).join('')).join('');
function mark(btn){for(const b of grid.querySelectorAll('.play.now'))b.classList.remove('now');if(btn)btn.classList.add('now')}
function play(k,c){
  const btn=grid.querySelector('[data-k="'+k+'"][data-c="'+c+'"]');
  if(audio){audio.pause();audio=null}
  const a=new Audio(SOUNDS[k+'-'+c].src);a.volume=vol.value/100;audio=a;mark(btn);col=k;
  a.addEventListener('ended',()=>{if(audio===a)mark(null)});
  return a.play().catch(()=>mark(null)).then(()=>new Promise(r=>{a.addEventListener('ended',r,{once:true});a.addEventListener('pause',r,{once:true})}));
}
grid.addEventListener('click',e=>{const b=e.target.closest('.play');if(b)play(b.dataset.k,b.dataset.c)});
vol.addEventListener('input',()=>{volv.textContent=vol.value+'%';if(audio)audio.volume=vol.value/100});
document.getElementById('seq').addEventListener('click',async()=>{for(const [c] of CUES){await play(col,c);await new Promise(r=>setTimeout(r,450))}});
document.getElementById('old').innerHTML=KINDS.map(([k,n])=>'<button type="button" data-old="'+k+'">旧版 · '+esc(n)+'</button>').join('');
document.getElementById('old').addEventListener('click',e=>{const b=e.target.closest('[data-old]');if(b&&window.playLegacySound){if(audio){audio.pause();audio=null;mark(null)}window.playLegacySound(b.dataset.old,vol.value/100).catch(()=>{})}});
}
</script>
</body>
</html>
`;

writeFileSync(out, html);
console.log(out);
