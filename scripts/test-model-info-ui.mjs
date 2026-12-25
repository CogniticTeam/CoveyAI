// Isolated desktop UI fixture (no real account, keys or provider calls): the circled "!" beside the official DeepSeek
// model explains the model and its peak hours, without Credits amounts; custom models have none.
import assert from 'node:assert/strict';import {createServer} from 'node:http';import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {chromium} from 'playwright-core';
const chrome=[process.env.TORA_CHROME_PATH,'/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path=>path&&existsSync(path));if(!chrome)throw Error('Chrome is required');
const shot=process.env.TORA_SCREENSHOT_DIR||tmpdir();
const home=mkdtempSync(join(tmpdir(),'tora-model-info-'));process.env.TORA_HOME=home;const token='isolated-account-token';
// The server may still list the retired V4 Pro and the old Flash name; Desktop shows neither.
// A service without prices by the clock sends no schedule.
let schedule;
const official=[['deepseek-flash','DeepSeek Flash',['text','image']],['deepseek-v4-pro','DeepSeek V4 Pro',['text']]];
const cloud=createServer((req,res)=>{const path=new URL(req.url,'http://fixture').pathname;const json=data=>{res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(data));};if(req.method==='OPTIONS')return json({});
 if(path==='/auth/me')return json({id:'groups-fixture',username:'groups-fixture'});
 if(path==='/models')return json({models:[{id:'fixture-model',provider:'custom',label:'自定义',model:'fixture-model',baseURL:cloudBase+'/v1',apiKey:token,enabled:true}]});
 if(path==='/tochat/quota')return json({enabled:true,catalogRevision:4,models:official.map(([id,name,input])=>({id,name,provider:'deepseek',efforts:['low','high','max'],context:1048576,modes:['chat','work','tocode'],input_modalities:input,enabled:true,allowed:true,...(id==='deepseek-flash'&&schedule?{schedule}:{}),minimumPlan:id==='deepseek-v4-pro'?'pro':'plus'})),remainingPercent:100,canUseAgent:true,subscription:{planId:'pro',name:'Covey Pro',expiresAt:'2099-01-01T00:00:00Z'},windows:[{key:'fiveHour',remainingPercent:100,resetAt:null}]});
 if(path==='/account/messages')return json({messages:[],unread:0});if(path==='/polls/config')return json({enabled:false,entryVisible:false});if(path==='/account/events-ticket'){res.writeHead(503,{'content-type':'application/json'});res.end('{}');return;}return json({});});
await new Promise(resolve=>cloud.listen(0,'127.0.0.1',resolve));const cloudBase='http://127.0.0.1:'+cloud.address().port;
mkdirSync(home,{recursive:true});writeFileSync(join(home,'config.json'),JSON.stringify({modelList:[{id:'fixture-model',provider:'custom',label:'自定义',model:'fixture-model',baseURL:cloudBase+'/v1',apiKey:token,enabled:true}]}));
const {startASAPIServer}=await import('../packages/core/src/asapi/server.js');const core=await startASAPIServer({port:0}),base='http://127.0.0.1:'+core.address().port;
const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
try{
 const next=Date.now()+90*6e4,base2={peakMultiple:2,offsetMinutes:480,windows:[['09:00','12:00'],['14:00','18:00']],nextChangeAt:new Date(next).toISOString()};
 for(const [lang,locale,timezoneId,colorScheme,period,texts] of [
  ['zh','zh-CN','Asia/Shanghai','light','peak',['现在是高峰时段','平峰的 2 倍','工作日 09:00–12:00、14:00–18:00','转为平峰']],
  ['zh-TW','zh-TW','Asia/Taipei','dark','offpeak',['現在是離峰時段','工作日 09:00–12:00、14:00–18:00','進入尖峰']],
  ['zh-HK','zh-HK','Asia/Hong_Kong','light','offpeak',['現在是非繁忙時段','工作日 09:00–12:00、14:00–18:00']],
  ['en','en-US','America/New_York','dark','offpeak',['It is off-peak now','2× as much','in your time zone: 20:00–23:00 and 01:00–05:00','Peak starts']],
  ['en-GB','en-GB','Europe/London','light',null,[]],
 ]){
  schedule=period&&{...base2,period};
  const context=await browser.newContext({viewport:{width:1100,height:760},locale,timezoneId,colorScheme,deviceScaleFactor:2,hasTouch:lang==='zh'});
  await context.addInitScript(({base,cloudBase,token,lang,locale,colorScheme})=>{for(const[key,value]of Object.entries({server_url:base,username:'groups-fixture',tora_auth_token:token,tora_auth_username:'groups-fixture',tora_auth_api:cloudBase,tora_language_preference:lang,theme:colorScheme,'tora:first-run:intro:v1':'1','tora:first-run:tour:v1':'1','tora:first-use-consent:v1':JSON.stringify({terms:true,privacy:true,crossBorder:true})}))localStorage.setItem(key,value);
   window.toraWindow={isMaximized:()=>false,onMaximizeChange:()=>{},reportLanguage:()=>{},reportTheme:()=>{},getSystemLocale:()=>locale,getRequiredUpdate:()=>null,onRequiredUpdate:()=>()=>{}};},{base,cloudBase,token,lang,locale,colorScheme});
  const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base);const selector=page.locator('#tour-llm-select');await selector.waitFor({timeout:15000});await selector.click();
  const picker=page.getByTestId('model-picker'),info=picker.getByTestId('model-info'),content=page.getByTestId('model-info-content');await info.waitFor({timeout:15000});
  assert.equal(await info.count(),1,'only the official DeepSeek model has one');
  await info.hover();await content.waitFor();
  const text=await content.innerText();
  for(const part of texts)assert.ok(text.includes(part),lang+': '+part+' in '+text);
  assert.ok(!/credit/i.test(text),'no Credits');assert.equal(await content.getByTestId('model-info-period').count(),period?1:0,'without a schedule only the model is explained');
  await page.waitForTimeout(250);
  const box=await picker.boundingBox(),tip=await content.boundingBox();
  assert.ok(tip.x>=0&&tip.x+tip.width<=1100&&tip.y>=0&&tip.y+tip.height<=760,'fits the window');
  const left=Math.min(box.x,tip.x)-14,top=Math.min(box.y,tip.y)-14;
  await page.screenshot({path:join(shot,`covey-model-info-${lang}.png`),clip:{x:left,y:top,width:Math.max(box.x+box.width,tip.x+tip.width)+14-left,height:Math.max(box.y+box.height,tip.y+tip.height)+14-top}});
  await page.mouse.move(5,5,{steps:8});await content.waitFor({state:'detached'});
  await info.focus();await content.waitFor();await page.keyboard.press('Enter');assert.ok(await content.isVisible(),'Enter keeps it open');
  assert.ok(await picker.isVisible(),'the picker stays and no model is chosen');
  if(lang==='zh'){await page.mouse.move(5,5,{steps:8});await picker.locator('[data-model-index]').first().focus();await content.waitFor({state:'detached'});await info.tap();await content.waitFor();assert.ok(await picker.isVisible(),'a tap explains and does not choose');}
  assert.deepEqual(errors,[]);await context.close();
 }
 console.log('DeepSeek model information verified (5 languages, light and dark, hover, keyboard, touch, no schedule).');
}finally{await browser.close();core.closeAllConnections?.();cloud.closeAllConnections?.();await Promise.all([new Promise(resolve=>core.close(resolve)),new Promise(resolve=>cloud.close(resolve))]);rmSync(home,{recursive:true,force:true});}
