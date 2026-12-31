// 电脑控制权限引导的文案，以及这台 Mac 的系统设置里各页的真实名字。
//
// 引导里提到的页名、按钮名直接读系统设置自己的文案（用系统语言，不是 Covey 的语言），
// 这样用户看到的字和系统设置里的一模一样；读不到时退回这里写好的名字。
import { nativeTexts } from './native-i18n.js';

const SECURITY_STRINGS = '/System/Library/ExtensionKit/Extensions/SecurityPrivacyExtension.appex/Contents/Resources/Localizable.loctable';

const TEXT = {
  zh: {
    title: '允许 Covey 操作这台 Mac',
    steps: {
      accessibility: { title: '点击和输入', how: '在「{pane}」中打开 {app}。', howAdd: ['点「＋」，按 ⌘⇧G 粘贴路径，选中 {app}', '打开「{master}」'] },
      screen: { title: '查看屏幕', how: '在「{pane}」中打开 {app}。' },
    },
    on: '已开启',
    drag: '列表里没有？把它拖进去',
    target: '要授权的程序',
    open: '打开系统设置',
    openCopy: '拷贝路径并打开设置',
    reopen: '重新打开设置',
    waiting: '开启后自动继续',
    restarting: '正在重启 {app}…',
    restart: '重启 {app}',
    retry: '重试',
    revoked: '这项权限已被关闭，请重新开启。',
    wrongApp: '刚才开启的是 Covey，请改为开启 {app}。',
    restartHint: '权限已开启，重启后生效。',
    unavailable: '{app} 没有响应。',
    settingsFailed: '没能打开系统设置，请手动前往「隐私与安全性」。',
    help: '没有生效？',
    helpItems: ['确认开启的是 {app}', '开关已打开仍无效：选中它点「－」移除，再重新添加', '列表里没有它，点「＋」添加'],
    copyPath: '拷贝路径',
    copied: '已拷贝',
    reveal: '在访达中显示',
    later: '稍后',
    close: '关闭',
    done: '可以操作电脑了',
    doneTask: '正在继续任务',
  },
  'zh-TW': {
    title: '允許 Covey 操作這台 Mac',
    steps: {
      accessibility: { title: '點按和輸入', how: '在「{pane}」中打開 {app}。', howAdd: ['點「＋」，按 ⌘⇧G 貼上路徑，選擇 {app}', '打開「{master}」'] },
      screen: { title: '查看螢幕', how: '在「{pane}」中打開 {app}。' },
    },
    on: '已開啟',
    drag: '列表裡沒有？把它拖進去',
    target: '要授權的程式',
    open: '打開系統設定',
    openCopy: '拷貝路徑並打開設定',
    reopen: '重新打開設定',
    waiting: '開啟後自動繼續',
    restarting: '正在重新啟動 {app}…',
    restart: '重新啟動 {app}',
    retry: '重試',
    revoked: '這項權限已被關閉，請重新開啟。',
    wrongApp: '剛才開啟的是 Covey，請改為開啟 {app}。',
    restartHint: '權限已開啟，重新啟動後生效。',
    unavailable: '{app} 沒有回應。',
    settingsFailed: '無法打開系統設定，請手動前往「隱私權與安全性」。',
    help: '沒有生效？',
    helpItems: ['確認開啟的是 {app}', '開關已打開仍無效：選取它點「－」移除，再重新加入', '列表裡沒有它，點「＋」加入'],
    copyPath: '拷貝路徑',
    copied: '已拷貝',
    reveal: '在 Finder 中顯示',
    later: '稍後',
    close: '關閉',
    done: '可以操作電腦了',
    doneTask: '正在繼續任務',
  },
  'en-US': {
    title: 'Let Covey use this Mac',
    steps: {
      accessibility: { title: 'Click and type', how: 'Turn on {app} in “{pane}”.', howAdd: ['Click +, press ⌘⇧G, paste the path and choose {app}', 'Turn on “{master}”'] },
      screen: { title: 'See the screen', how: 'Turn on {app} in “{pane}”.' },
    },
    on: 'On',
    drag: 'Not in the list? Drag it in',
    target: 'App to allow',
    open: 'Open System Settings',
    openCopy: 'Copy path and open Settings',
    reopen: 'Open Settings again',
    waiting: 'Continues once it’s on',
    restarting: 'Restarting {app}…',
    restart: 'Restart {app}',
    retry: 'Try again',
    revoked: 'This permission was turned off. Turn it on again.',
    wrongApp: 'You turned on Covey. Turn on {app} instead.',
    restartHint: 'It’s on. Restart to apply it.',
    unavailable: '{app} isn’t responding.',
    settingsFailed: 'Couldn’t open System Settings. Go to Privacy & Security yourself.',
    help: 'Not working?',
    helpItems: ['Check that {app} is the one turned on', 'Already on? Remove it with −, then add it again', 'Not in the list? Add it with +'],
    copyPath: 'Copy path',
    copied: 'Copied',
    reveal: 'Show in Finder',
    later: 'Later',
    close: 'Close',
    done: 'Covey can use this Mac',
    doneTask: 'Continuing your task',
  },
};

export function guideStrings(language) {
  const lang = String(language || '');
  if (/^zh-(tw|hk|mo|hant)/i.test(lang)) return TEXT['zh-TW'];
  return lang.startsWith('zh') ? TEXT.zh : nativeTexts(lang, 'permissions') ?? TEXT['en-US'];
}

/** 把 {app}、{pane} 之类填进整棵文案。 */
export function fillText(value, vars) {
  if (typeof value === 'string') return value.replace(/\{(\w+)\}/g, (all, k) => vars[k] ?? all);
  if (Array.isArray(value)) return value.map(v => fillText(v, vars));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillText(v, vars)]));
}

const FALLBACK = {
  classic: {
    zh: { accessibility: '辅助功能', screen: '录屏与系统录音' },
    'zh-TW': { accessibility: '輔助使用', screen: '螢幕與系統錄音' },
    en: { accessibility: 'Accessibility', screen: 'Screen & System Audio Recording' },
  },
  override: 'System & App Protection Override',
  master: 'Control Your Entire Mac and All Apps',
};

/** 系统语言（zh-Hans-CN、en-US…）在系统设置文案表里可能的键，由具体到宽泛。 */
export function loctableKeys(systemLanguage) {
  const parts = String(systemLanguage || '').replace(/_/g, '-').split('-').filter(Boolean);
  const base = (parts[0] || 'en').toLowerCase();
  const region = parts.find((p, i) => i > 0 && /^[A-Z]{2}$/.test(p));
  if (base === 'zh') {
    const hant = parts.includes('Hant') || (!parts.includes('Hans') && ['TW', 'HK', 'MO'].includes(region));
    if (!hant) return ['zh_CN', 'en'];
    return region === 'HK' || region === 'MO' ? ['zh_HK', 'zh_TW', 'en'] : ['zh_TW', 'en'];
  }
  return [...(region ? [`${base}_${region}`] : []), base, 'en'];
}

/**
 * 这台 Mac 的系统设置：
 *   mode 'classic'   「辅助功能」列表，可以拖进去；App 申请后系统会自动列出来。
 *   mode 'override'  macOS 27.3 起，普通 App 在「System & App Protection Override」里，
 *                    只能点「＋」添加，再打开 “Control Your Entire Mac and All Apps”。
 * 以系统设置自己的文案判断，读不到时按版本号（≥ 27.3）。
 */
export function readSettingsPanes({ run, systemVersion = '', systemLanguage = 'en' } = {}) {
  const raw = (key) => {
    try { return String(run('plutil', ['-extract', key, 'raw', '-o', '-', SECURITY_STRINGS]) || '').trim(); }
    catch { return ''; }
  };
  const title = raw('en.ACCESSIBILITY');
  const [major, minor] = String(systemVersion).split('.').map(n => Number(n) || 0);
  const override = title ? /protection override/i.test(title) : major > 27 || (major === 27 && minor >= 3);
  const mode = override ? 'override' : 'classic';
  const read = (key) => {
    if (!title) return '';
    for (const lang of loctableKeys(systemLanguage)) { const v = raw(`${lang}.${key}`); if (v) return v; }
    return '';
  };
  const names = FALLBACK.classic[loctableKeys(systemLanguage)[0].startsWith('zh_') ? (loctableKeys(systemLanguage)[0] === 'zh_CN' ? 'zh' : 'zh-TW') : 'en'];
  return {
    mode,
    accessibility: read('ACCESSIBILITY') || (override ? FALLBACK.override : names.accessibility),
    screen: read('SCREENANDAUDIOCAPTURE') || names.screen,
    master: override ? read('ACCESSIBILITY_DESTINATIONS_GLOBAL_SWITCH') || FALLBACK.master : '',
  };
}
