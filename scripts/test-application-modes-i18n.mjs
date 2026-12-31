import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import { readLocale } from './lib/locales.mjs';
const root=new URL('../packages/desktop/frontend/',import.meta.url),require=createRequire(new URL('package.json',root));
const ts=require('typescript');
const languages=['en','en-GB','en-US','zh','zh-HK','zh-TW'];
const packs=Object.fromEntries(languages.map(code=>[code,readLocale(code)]));
function load(file,imports={}){
 const output=ts.transpileModule(readFileSync(new URL(file,root),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 const exports={};vm.runInNewContext(output,{exports,require:name=>{if(!(name in imports))throw Error('Unexpected import '+name);return imports[name];}});return exports;
}
const {normalizeLanguage,LANGUAGE_OPTIONS,messageTranslationLanguage}=load('src/i18n/languages.ts');

test('语言目录包含两个繁体地区，系统和旧设置的映射一致',()=>{
 assert.equal(LANGUAGE_OPTIONS.length,9);
 assert.ok(!LANGUAGE_OPTIONS.some(option=>option.value==='zh-Hant'||option.value==='en'));
 assert.equal(packs['en-GB'].settings.general.behavior,'Behaviour');
 assert.equal(packs['en-US'].settings.general.behavior,'Behavior');
 for(const [value,expected]of [['en','en-US'],['en_US','en-US'],['en-GB','en-GB'],['en_UK','en-GB'],['en-US-u-hc-h12','en-US'],['en-GB-u-hc-h23','en-GB'],['zh_HK','zh-HK'],['zh-Hant-HK','zh-HK'],['zh-MO','zh-HK'],['zh-Hant-MO','zh-HK'],['zh_TW','zh-TW'],['zh-Hant-TW','zh-TW'],['zh-Hant','zh-TW'],['zh-CN','zh']])assert.equal(normalizeLanguage(value),expected,value);
});

test('界面地区保持独立，旧消息翻译接口使用受支持的语言代码，未知来源仍可翻译',()=>{
 for(const [value,expected]of [['en-GB','en'],['en-US','en'],['en','en'],['zh-HK','zh-Hant'],['zh-TW','zh-Hant'],['zh-Hant','zh-Hant'],['ru','ru'],['ar',null],['ja',null]])assert.equal(messageTranslationLanguage(value),expected,value);
 assert.equal(messageTranslationLanguage(null),null);
 assert.equal(messageTranslationLanguage('unknown'),null);
 assert.equal(normalizeLanguage('zh-wenyan'),'zh');
 assert.equal(normalizeLanguage('ja-JP'),null);
 assert.equal(normalizeLanguage('ar-EG'),'ar');
 assert.equal(messageTranslationLanguage('en'),messageTranslationLanguage('en-GB'));
});
