// Isolated desktop UI fixture (no real account, keys or provider calls): the model picker
// groups official models before custom ones, each under its own heading.
import assert from 'node:assert/strict';import {createServer} from 'node:http';import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {chromium} from 'playwright-core';
const chrome=[process.env.TORA_CHROME_PATH,'/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path=>path&&existsSync(path));if(!chrome)throw Error('Chrome is required');
const shot=process.env.TORA_SCREENSHOT_DIR||tmpdir();
const home=mkdtempSync(join(tmpdir(),'tora-picker-groups-'));process.env.TORA_HOME=home;const token='isolated-account-token';
// The server may still list the retired V4 Pro and the old Flash name; Desktop shows neither.
const official=[['deepseek-flash','DeepSeek Flash',['text','image']],['deepseek-v4-pro','DeepSeek V4 Pro',['text']]];
const cloud=createServer((req,res)=>{const path=new URL(req.url,'http://fixture').pathname;const json=data=>{res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(data));};if(req.method==='OPTIONS')return json({});
 if(path==='/auth/me')return json({id:'groups-fixture',username:'groups-fixture'});
 if(path==='/models')return json({models:[{id:'fixture-model',provider:'custom',label:'自定义',model:'fixture-model',baseURL:cloudBase+'/v1',apiKey:token,enabled:true}]});
 if(path==='/tochat/quota')return json({enabled:true,catalogRevision:4,models:official.map(([id,name,input])=>({id,name,provider:'deepseek',efforts:['low','high','max'],context:1048576,modes:['chat','work','tocode'],input_modalities:input,enabled:true,allowed:true,minimumPlan:id==='deepseek-v4-pro'?'pro':'plus'})),remainingPercent:100,canUseAgent:true,subscription:{planId:'pro',name:'Covey Pro',expiresAt:'2099-01-01T00:00:00Z'},windows:[{key:'fiveHour',remainingPercent:100,resetAt:null}]});
 if(path==='/account/messages')return json({messages:[],unread:0});if(path==='/polls/config')return json({enabled:false,entryVisible:false});if(path==='/account/events-ticket'){res.writeHead(503,{'content-type':'application/json'});res.end('{}');return;}return json({});});
await new Promise(resolve=>cloud.listen(0,'127.0.0.1',resolve));const cloudBase='http://127.0.0.1:'+cloud.address().port;
mkdirSync(home,{recursive:true});writeFileSync(join(home,'config.json'),JSON.stringify({modelList:[{id:'fixture-model',provider:'custom',label:'自定义',model:'fixture-model',baseURL:cloudBase+'/v1',apiKey:token,enabled:true}]}));
const {startASAPIServer}=await import('../packages/core/src/asapi/server.js');const core=await startASAPIServer({port:0}),base='http://127.0.0.1:'+core.address().port;
const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
try{
 for(const [lang,locale,officialLabel,customLabel] of [['zh','zh-CN','官方模型','自定义模型'],['en','en-US','Official models','Custom models']]){
  const context=await browser.newContext({viewport:{width:1100,height:760},locale,deviceScaleFactor:2});
  await context.addInitScript(({base,cloudBase,token,lang,locale})=>{for(const[key,value]of Object.entries({server_url:base,username:'groups-fixture',tora_auth_token:token,tora_auth_username:'groups-fixture',tora_auth_api:cloudBase,tora_language_preference:lang,'tora:first-run:intro:v1':'1','tora:first-run:tour:v1':'1','tora:first-use-consent:v1':JSON.stringify({terms:true,privacy:true,crossBorder:true})}))localStorage.setItem(key,value);
   window.toraWindow={isMaximized:()=>false,onMaximizeChange:()=>{},reportLanguage:()=>{},reportTheme:()=>{},getSystemLocale:()=>locale,getRequiredUpdate:()=>null,onRequiredUpdate:()=>()=>{}};},{base,cloudBase,token,lang,locale});
  const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base);const selector=page.locator('#tour-llm-select');await selector.waitFor({timeout:15000});await selector.click();
  const picker=page.getByTestId('model-picker');await picker.getByRole('button',{name:/^DeepSeek-V4\.1-Flash-1214/}).waitFor({timeout:15000});
  assert.deepEqual(await picker.getByTestId('model-group').allInnerTexts(),[officialLabel,customLabel]);
  const order=await picker.locator('[data-model-index], [data-testid="model-group"]').allInnerTexts();
  assert.deepEqual(order.map(text=>text.replace(/\s*\d$/,'').trim()),[officialLabel,'DeepSeek-V4.1-Flash-1214',customLabel,'fixture-model']);
  await page.screenshot({path:join(shot,`tora-model-picker-groups-${lang}.png`),clip:await picker.boundingBox().then(box=>({x:box.x-12,y:box.y-12,width:box.width+24,height:box.height+24}))});
  assert.deepEqual(errors,[]);await context.close();
 }
 console.log('Model picker groups official and custom models verified (zh, en).');
}finally{await browser.close();core.closeAllConnections?.();cloud.closeAllConnections?.();await Promise.all([new Promise(resolve=>core.close(resolve)),new Promise(resolve=>cloud.close(resolve))]);rmSync(home,{recursive:true,force:true});}
