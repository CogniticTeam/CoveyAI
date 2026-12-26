// Colors, fonts and language shared by the three file types.
//
// Fonts: Latin text is Arial. Chinese text goes through the theme's per-script fonts, the way Office's own templates
// do it: Office on Windows and Mac picks Microsoft YaHei / JhengHei, and apps without them fall back to the system's
// Chinese font (PingFang), which has nearly the same widths.
import { esc, XML_HEAD } from './xml.js';

export const PALETTES = {
  ink: { dark: '1F2933', primary: '2B4C6F', soft: 'EEF2F6', accents: ['2B4C6F', 'C8762B', '4F8A8B', '8A5A83', '7A8794', 'B8A04A'] },
  forest: { dark: '1E2B26', primary: '2F6B4F', soft: 'EEF4F0', accents: ['2F6B4F', 'C9943A', '4B7F9B', 'A65B4B', '7B8B80', '8C7BA6'] },
  ember: { dark: '2E2320', primary: 'A8452C', soft: 'F8F0ED', accents: ['A8452C', '3F6B7A', 'D19A3D', '6B7F4F', '8C7B75', '7A5080'] },
  plum: { dark: '2A2230', primary: '6A3F78', soft: 'F4F0F6', accents: ['6A3F78', 'C27A4A', '3F7F86', 'A84E6B', '857C8C', '7F8F4E'] },
  graphite: { dark: '1C1F23', primary: '3A4149', soft: 'F1F2F4', accents: ['3A4149', '2F7FA8', 'D08A3A', '5E9270', 'A3545A', '9199A1'] },
};
export const PALETTE_NAMES = Object.keys(PALETTES);
export const palette = name => PALETTES[name] ?? PALETTES.ink;

const HANT = /[這個們來時會說對還為學過後國見長開關點現樣實動發經電話車書寫讓應該將與產業務報總計專門圖題際區縣廠價質買賣請錢錄據簡]/g;
const HANS = /[这个们来时会说对还为学过后国见长开关点现样实动发经电话车书写让应该将与产业务报总计专门图题际区县厂价质买卖请钱录据简]/g;

/** zh-CN, zh-TW or en-US, from the text itself. */
export function detectLanguage(text) {
  const sample = String(text ?? '').slice(0, 20_000);
  const han = sample.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  if (!han || han * 12 < (sample.match(/[a-z]/gi)?.length ?? 0)) return 'en-US';
  const shared = new Set((sample.match(HANT) ?? []).filter(char => HANS.source.includes(char)));
  const hant = (sample.match(HANT) ?? []).filter(char => !shared.has(char)).length;
  const hans = (sample.match(HANS) ?? []).filter(char => !HANT.source.includes(char)).length;
  return hant > hans ? 'zh-TW' : 'zh-CN';
}
export const languageOf = (value, text) => (['zh-CN', 'zh-TW', 'en-US'].includes(value) ? value : value === 'en' ? 'en-US' : detectLanguage(text));

export const LATIN_FONT = 'Arial';
export const eastAsianFont = language => (language === 'zh-TW' ? 'Microsoft JhengHei' : 'Microsoft YaHei');

export function themeXml(name) {
  const { dark, primary, soft, accents } = palette(name);
  const color = (tag, value) => `<a:${tag}><a:srgbClr val="${value}"/></a:${tag}>`;
  const font = tag => `<a:${tag}><a:latin typeface="${LATIN_FONT}"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Hans" typeface="微软雅黑"/><a:font script="Hant" typeface="微軟正黑體"/></a:${tag}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = width => `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
  const effect = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  return `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Covey ${esc(name)}"><a:themeElements><a:clrScheme name="Covey ${esc(name)}">${color('dk1', dark)}${color('lt1', 'FFFFFF')}${color('dk2', primary)}${color('lt2', soft)}${accents.map((value, i) => color(`accent${i + 1}`, value)).join('')}${color('hlink', '1F6FB2')}${color('folHlink', '7A5C99')}</a:clrScheme><a:fontScheme name="Covey">${font('majorFont')}${font('minorFont')}</a:fontScheme><a:fmtScheme name="Covey"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}
export const THEME_TYPE = 'application/vnd.openxmlformats-officedocument.theme+xml';

/** Mixes a hex color with white (amount 0..1 = how much white). */
export function tint(hex, amount) {
  return [0, 2, 4].map(at => Math.round(parseInt(hex.slice(at, at + 2), 16) * (1 - amount) + 255 * amount).toString(16).padStart(2, '0')).join('').toUpperCase();
}
