// Isolated desktop UI fixture (no real account, keys or provider calls): Claude models the plan does not
// include show a lock, cannot be picked, and their tooltip leads to the subscription page.
import assert from 'node:assert/strict';import {createServer} from 'node:http';import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {chromium} from 'playwright-core';
const chrome=[process.env.TORA_CHROME_PATH,'/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path=>path&&existsSync(path));if(!chrome)throw Error('Chrome is required');
const shot=process.env.TORA_SCREENSHOT_DIR||tmpdir();
const home=mkdtempSync(join(tmpdir(),'covey-picker-lock-'));process.env.TORA_HOME=home;const token='isolated-account-token';
const RANK={free:0,plus:1,pro:2,max5:3};let plan='free',used=40;
const claude=[['claude-haiku-5-5','Claude Haiku 5.5',null],['claude-sonnet-5-6','Claude Sonnet 5.6','pro'],['claude-opus-5-6','Claude Opus 5.6','pro'],['claude-fable-5-2','Claude Fable 5.2','max5']];
const quota=()=>({enabled:true,catalogRevision:6,models:[{id:'deepseek-flash',name:'DeepSeek Flash',provider:'deepseek',efforts:['low','high','max'],context:1048576,modes:['chat','work','tocode'],input_modalities:['text','image'],enabled:true,allowed:true,minimumPlan:'plus'}],
 modelPool:{enabled:true,shared:[{id:'deepseek-flash'}],eligible:true,planId:plan==='free'?null:plan,windows:[],models:claude.map(([id,name,minimum])=>({id,name,provider:'anthropic',context:1000000,maxOutput:64000,efforts:['low','medium','high','xhigh','max'],input_modalities:['text','image'],modes:['chat','work','tocode'],minimumPlan:minimum,free:false,allowed:!minimum||RANK[plan]>=RANK[minimum]}))},
 ...allowance(),subscription:plan==='free'?null:{planId:plan,name:'Covey',expiresAt:'2099-01-01T00:00:00Z'}});
const LIMITS={free:[100,400],plus:[500,2000],pro:[1200,4000],max5:[6000,20000]};
const allowance=()=>{const windows=['fiveHour','week'].map((key,index)=>{const limit=LIMITS[plan][index],spent=Math.min(used,limit);return{key,limitCredits:limit,availableCredits:limit-spent,remainingPercent:(limit-spent)/limit*100,resetAt:'2099-01-02T03:04:00Z'};});
 return{sharedPool:true,workAllowed:true,windows,remainingPercent:windows[0].remainingPercent,canUseAgent:windows[0].availableCredits>0};};
const cloud=createServer((req,res)=>{const path=new URL(req.url,'http://fixture').pathname;const json=data=>{res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(data));};if(req.method==='OPTIONS')return json({});
 if(path==='/auth/me')return json({id:'lock-fixture',username:'lock-fixture'});
 if(path==='/models')return json({models:[{id:'fixture-model',provider:'custom',label:'自定义',model:'fixture-model',baseURL:cloudBase+'/v1',apiKey:token,enabled:true}]});
 if(path==='/tochat/quota')return json(quota());
 if(path==='/quota/overview')return json({...quota(),modelPool:undefined,availableCards:0,cards:[],history:[]});
 if(path==='/account/messages')return json({messages:[],unread:0});if(path==='/polls/config')return json({enabled:false,entryVisible:false});if(path==='/account/events-ticket'){res.writeHead(503,{'content-type':'application/json'});res.end('{}');return;}return json({});});
await new Promise(resolve=>cloud.listen(0,'127.0.0.1',resolve));const cloudBase='http://127.0.0.1:'+cloud.address().port;
mkdirSync(home,{recursive:true});writeFileSync(join(home,'config.json'),JSON.stringify({modelList:[{id:'fixture-model',provider:'custom',label:'自定义',model:'fixture-model',baseURL:cloudBase+'/v1',apiKey:token,enabled:true}]}));
const {startASAPIServer}=await import('../packages/core/src/asapi/server.js');const core=await startASAPIServer({port:0}),base='http://127.0.0.1:'+core.address().port;
const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
const names=claude.map(([,name])=>name);
try{
 for(const [account,lang,locale,scheme,hints] of [
  ['free','zh','zh-CN','light',{'Claude Sonnet 5.6':'Pro 以上解锁访问权限','Claude Opus 5.6':'Pro 以上解锁访问权限','Claude Fable 5.2':'Max 以上解锁访问权限'}],
  ['free','zh','zh-CN','dark',{'Claude Sonnet 5.6':'Pro 以上解锁访问权限'}],
  ['free','zh-TW','zh-TW','light',{'Claude Sonnet 5.6':'Pro 以上解鎖存取權限'}],
  ['plus','en','en-US','light',{'Claude Sonnet 5.6':'Unlocks with Pro or higher'}],
  ['pro','zh','zh-CN','light',{'Claude Fable 5.2':'Max 以上解锁访问权限'}],
  ['max5','zh','zh-CN','light',{}],
 ]){
  plan=account;
  const context=await browser.newContext({viewport:{width:1100,height:760},locale,colorScheme:scheme,deviceScaleFactor:2});
  await context.addInitScript(({base,cloudBase,token,lang,locale,scheme})=>{for(const[key,value]of Object.entries({server_url:base,username:'lock-fixture',tora_auth_token:token,tora_auth_username:'lock-fixture',tora_auth_api:cloudBase,tora_language_preference:lang,theme:scheme,'tora:first-run:intro:v1':'1','tora:first-run:tour:v1':'1','tora:first-use-consent:v1':JSON.stringify({terms:true,privacy:true,crossBorder:true})}))localStorage.setItem(key,value);
   window.toraWindow={isMaximized:()=>false,onMaximizeChange:()=>{},reportLanguage:()=>{},reportTheme:()=>{},getSystemLocale:()=>locale,getRequiredUpdate:()=>null,onRequiredUpdate:()=>()=>{}};},{base,cloudBase,token,lang,locale,scheme});
  const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base);const selector=page.locator('#tour-llm-select');await selector.waitFor({timeout:15000});await selector.click();
  const picker=page.getByTestId('model-picker'),row=name=>picker.locator('[data-model-index]').filter({hasText:name});
  await row('Claude Haiku 5.5').waitFor({timeout:15000});
  assert.deepEqual((await picker.locator('[data-model-index]').allInnerTexts()).map(text=>text.replace(/\n\d$/,'').trim()),['DeepSeek-V4.1-Flash-1214',...names,'fixture-model']);
  const open=names.filter((_,index)=>!claude[index][2]||RANK[account]>=RANK[claude[index][2]]);
  for(const name of names)assert.equal(await row(name).getAttribute('aria-disabled'),open.includes(name)?null:'true',account+' '+name);
  const tip=page.getByTestId('model-unlock');
  for(const [name,hint] of Object.entries(hints)){
   await row(name).hover();await tip.waitFor();await page.waitForFunction(text=>document.querySelector('[data-testid=model-unlock]')?.textContent.includes(text),hint);
   await page.waitForTimeout(250);
   if(name==='Claude Sonnet 5.6'||account==='pro')await page.screenshot({path:join(shot,`covey-model-lock-${account}-${lang}-${scheme}.png`)});
   const before=await selector.innerText();await row(name).click({force:true});await page.waitForTimeout(150);assert.equal(await tip.isVisible(),true,'pressing it keeps the hint');assert.equal(await picker.isVisible(),true,'a locked model does not close the menu');assert.equal(await selector.innerText(),before);
  }
  if(Object.keys(hints).length){
   await row(Object.keys(hints)[0]).hover();await tip.waitFor();const button=tip.getByRole('button').first();await button.hover();await page.waitForTimeout(400);assert.equal(await tip.isVisible(),true,'the tooltip stays while moving to its button');
   await button.click();await page.getByRole('dialog').waitFor();await page.waitForTimeout(500);
   assert.equal(await picker.count(),0);
   assert.match(await page.getByRole('dialog').innerText(),/订阅|訂閱|Subscription|Plans/);
   if(account==='free'&&lang==='zh'&&scheme==='light')await page.screenshot({path:join(shot,'covey-model-lock-subscription.png')});
  }else{
   await row('Claude Fable 5.2').click();await page.waitForFunction(()=>document.querySelector('#tour-llm-select')?.textContent.includes('Claude Fable 5.2'));
   await selector.click();await picker.getByRole('button',{name:/思考强度/}).click();
   assert.deepEqual(await page.getByTestId('reasoning-effort-tick').evaluateAll(items=>items.map(item=>item.dataset.effort)),['low','medium','high','xhigh','max']);
   await page.screenshot({path:join(shot,'covey-model-lock-max.png')});
   await page.keyboard.press('Escape');
   // Credits are left, so nothing warns.
   await page.locator('textarea,[contenteditable=true]').first().fill('hello');await page.waitForTimeout(300);
   assert.equal(await page.getByText(/额度已用完|需要 .* 或以上/).count(),0);
  }
  // The quota page shows one allowance for DeepSeek and Claude, for every plan, and follows new usage.
  await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'detached'});
  await page.getByRole('button',{name:/lock-fixture/}).first().click();await page.getByTestId('open-quota').click();
  const quotaPage=page.getByTestId('quota-page'),[five,week]=LIMITS[account];
  for(const limit of [five,week])await quotaPage.getByText(new RegExp(`(剩余|剩餘) ${Math.floor((limit-40)/limit*100)}%|^${Math.floor((limit-40)/limit*100)}% remaining`)).first().waitFor({timeout:15000});
  assert.doesNotMatch(await quotaPage.innerText(),/Credits/);
  assert.equal(await quotaPage.locator('progress').count(),2,'one allowance');
  assert.match(await quotaPage.innerText(),/DeepSeek (和|and) Claude/);assert.doesNotMatch(await quotaPage.innerText(),/免费|免費|free,|不占用|不扣/);
  await page.waitForTimeout(300);await page.screenshot({path:join(shot,`covey-quota-${account}-${lang}-${scheme}.png`)});
  used=five;await page.getByRole('button',{name:/刷新额度|重新整理額度|Refresh/}).click();await quotaPage.getByText(/^((剩余|剩餘) 0%|0% remaining)$/).first().waitFor();
  // Used up: the composer says so before anything is sent, with the time it comes back.
  await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'detached'});await page.reload();
  await selector.click();await row('Claude Haiku 5.5').click();
  await page.getByText(/额度已用完，将从|額度已用完，將從|Allowance used up/).waitFor({timeout:15000});
  await page.waitForTimeout(400);if(scheme==='light'&&account!=='pro')await page.screenshot({path:join(shot,`covey-quota-usedup-${account}-${lang}.png`)});
  used=40;
  assert.deepEqual(errors,[]);await context.close();
 }
 console.log('Locked Claude models verified (free, Chat+, Pro, Max; zh, zh-TW, en; light, dark).');
}finally{await browser.close();core.closeAllConnections?.();cloud.closeAllConnections?.();await Promise.all([new Promise(resolve=>core.close(resolve)),new Promise(resolve=>cloud.close(resolve))]);rmSync(home,{recursive:true,force:true});}
