// Real in-app upgrade with signed builds: a copy of the previous Covey.app updates from a local feed through
// Squirrel, then the replaced app is started. Hidden windows, own profile, no automatic relaunch (that would open
// the user's own profile). HOME stays real, because a changed HOME makes macOS offer to reset the keychain; the two
// updater caches under ~/Library/Caches are moved aside and put back. Close Covey first. macOS only, outside the sandbox.
// Usage: node scripts/test-signed-upgrade.mjs <repo root> <old Covey.app> <folder with new latest-mac.yml and zip> <temp folder>
// The old version first signs in to a stand-in account and writes a chat and a memory; the new
// version must show the same. PERM=1 also prints the permission states the new build reads.
import {createRequire} from 'node:module';import {createServer} from 'node:https';import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,statSync,createReadStream,existsSync,renameSync} from 'node:fs';import {join} from 'node:path';import {homedir} from 'node:os';
const [,,root,oldApp,newDir,base]=process.argv;const {_electron}=createRequire(root+'/package.json')('playwright-core');
const H=mkdtempSync(join(base,'upg-'));mkdirSync(join(H,'Apps'));
const A=join(H,'Apps/Covey.app');execFileSync('/usr/bin/ditto',[oldApp,A]);
const ver=()=>execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',A+'/Contents/Info.plist'],{encoding:'utf8'}).trim();
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=cogniticteam.com','-keyout',H+'/k','-out',H+'/c'],{stdio:'ignore'});
let geo;const geoReady=()=>new Promise(r=>geo=r);let gate=geoReady();const hits=[];let feedOpen=false;
const cloud=p=>p==='/auth/me'?{id:7,username:'upgrade',email:'upgrade@fixture.invalid'}:p==='/models'?{models:[]}:p==='/account/messages'?{messages:[],unread:0}:p==='/account/events-ticket'?{ticket:'t'}:p==='/tochat/quota'?{enabled:false,models:[],remainingPercent:100,canUseAgent:true,subscription:null,windows:[]}:p==='/polls/config'?{enabled:false,entryVisible:false}:null;
const cors=q=>({'access-control-allow-origin':'*','access-control-allow-methods':'*','access-control-allow-headers':q.headers['access-control-request-headers']||'*'});
const want=/^version: (\S+)/m.exec(readFileSync(newDir+'/latest-mac.yml','utf8'))[1];
const srv=createServer({key:readFileSync(H+'/k'),cert:readFileSync(H+'/c')},async(q,r)=>{const u=new URL(q.url,'https://x');hits.push(u.pathname);
 if(u.pathname==='/geo'){await gate;r.setHeader('content-type','application/json');return r.end('{"country":"SG"}');}
 if(u.pathname==='/v1/chat/completions'){let b='';for await(const c of q)b+=c;const say=JSON.parse(b).stream;if(!say){r.setHeader('content-type','application/json');return r.end(JSON.stringify({choices:[{message:{role:'assistant',content:'升级前的对话'},finish_reason:'stop'}]}));}r.setHeader('content-type','text/event-stream');return r.end('data: '+JSON.stringify({choices:[{index:0,delta:{content:'升级前写的回答'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');}
 if(q.method==='OPTIONS'){r.writeHead(204,cors(q));return r.end();}
 if(cloud(u.pathname)){r.writeHead(200,{...cors(q),'content-type':'application/json'});return r.end(JSON.stringify(cloud(u.pathname)));}
 if(feedOpen&&u.pathname==='/downloads/latest-mac.yml')return r.end(readFileSync(newDir+'/latest-mac.yml'));
 const f=join(newDir,u.pathname.split('/').pop());
 if(feedOpen&&u.pathname.startsWith('/downloads/')&&existsSync(f)){r.writeHead(200,{'content-length':statSync(f).size});return createReadStream(f).pipe(r);}
 r.writeHead(404,cors(q));r.end('{}');});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
if(/\/Covey\.app\/Contents\/MacOS\/Covey$/m.test(execFileSync('ps',['axo','comm'],{encoding:'utf8'})))throw Error('Covey is running, close it first');
const caches=['@toradesktop-updater','com.cocode.desktop.ShipIt'].map(n=>join(homedir(),'Library/Caches',n)).filter(p=>existsSync(p)||(process.on('exit',()=>existsSync(p)&&renameSync(p,join(H,'left-'+p.split('/').pop()))),false));
for(const p of caches)renameSync(p,p+'.upgrade-test');
let restored=false;const restore=()=>{if(restored)return;restored=true;for(const p of caches){if(existsSync(p))renameSync(p,join(H,'used-'+p.split('/').pop()));renameSync(p+'.upgrade-test',p);}};
process.on('exit',restore);for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>process.exit(1));
const env={...process.env,TORA_HOME:H+'/.tora'};for(const k of ['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'])delete env[k];
const wait=async(f,l,t=60000)=>{const e=Date.now()+t;for(;;){const v=await f();if(v)return v;if(Date.now()>e)throw Error('timeout '+l);await new Promise(r=>setTimeout(r,200));}};
async function start(){gate=geoReady();const t=Date.now();
 const app=await _electron.launch({executablePath:A+'/Contents/MacOS/Covey',env,timeout:60000,args:[`--user-data-dir=${H}/data`,'--ignore-certificate-errors','--no-proxy-server','--use-mock-keychain',`--host-resolver-rules=MAP * 127.0.0.1:${srv.address().port}, EXCLUDE 127.0.0.1`]});
 app.process().stderr.on('data',d=>process.env.DEBUG&&process.stderr.write(d));
 const info=await app.evaluate(({app,dialog,autoUpdater,BrowserWindow})=>{
  for(const n of ['showMessageBox','showErrorBox','showOpenDialog','showSaveDialog'])dialog[n]=async()=>({response:1,canceled:true});
  const hide=w=>{w.show=()=>{};w.setOpacity(0);w.setIgnoreMouseEvents(true);setImmediate(()=>{if(!w.isDestroyed())w.hide()})};
  BrowserWindow.getAllWindows().forEach(hide);app.on('browser-window-created',(_e,w)=>hide(w));app.dock?.hide();
  globalThis.__q=0;autoUpdater.quitAndInstall=()=>{globalThis.__q++;app.quit()};
  return {v:app.getVersion(),packaged:app.isPackaged,data:app.getPath('userData'),early:BrowserWindow.getAllWindows().length,patched:/__q/.test(String(autoUpdater.quitAndInstall))}});
 console.log('start',JSON.stringify(info));if(!info.data.startsWith(H)||!info.patched){await app.close();throw Error('not isolated')}
 geo();const page=await wait(()=>app.windows().find(p=>/^http:\/\/127/.test(p.url())),'window');await page.waitForFunction(()=>!!window.toraWindow);console.log('window ms',Date.now()-t);
 return {app,page};}
// Everything the person has, as the app itself reports it.
const kept=page=>page.evaluate(async()=>{const get=async p=>(await fetch(p)).json(),bridge=Object.values(window).find(v=>v&&typeof v==='object'&&typeof v.getToken==='function');
 const agent=(await get('/agent/')).agents[0].id,list=(await get('/sessions/?agent_id='+agent)).sessions.map(s=>s.session??s),out=[];
 for(const s of list)out.push({id:s.id,name:s.name??s.config?.name,messages:(await get('/sessions/'+s.id+'/messages')).messages.map(m=>[m.id,m.role,m.content.filter(b=>b.type==='text').map(b=>b.text).join('')])});
 const memories=await get('/memories');return {signedIn:[bridge.getToken(),bridge.getUsername()],sessions:out,memories:(memories.memories??memories.items??memories).map(m=>[m.id,m.content])}});
// A full-access automation from before 1.1.14 becomes a scheduled task that asks before risky actions.
const tasks=page=>page.evaluate(async()=>(await(await fetch('/schedule/')).json()).schedules.map(s=>[s.id,s.data.name,s.data.description,s.data.cron_expression,s.data.permission_mode]));
async function seed(page){await page.evaluate(async()=>{const bridge=Object.values(window).find(v=>v&&typeof v==='object'&&typeof v.setToken==='function');await bridge.setToken('fixture-token');await bridge.setUsername('upgrade');
 for(const [k,v] of Object.entries({server_url:location.origin,username:'upgrade','tora:first-run:intro:v1':'1','tora:first-run:tour:v1':'1','covey:permission-onboarding:v1':'done','tora:first-use-consent:v1':JSON.stringify({terms:true,privacy:true,crossBorder:true})}))localStorage.setItem(k,v);});
 await page.reload();await page.waitForFunction(()=>!!window.toraWindow);
 await wait(()=>page.evaluate(async()=>(await fetch('/credential/',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status!==403),'the account',30000);
 await page.evaluate(async()=>{const send=async(p,b)=>{const r=await fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});if(!r.ok)throw Error(p+' '+r.status+' '+await r.text());return r.json()};
 const made=await send('/credential/',{data:{type:'openai_compatible',name:'Fixture',base_url:'https://model.fixture.invalid/v1',api_key:'fixture-key'}}),agent_id=(await(await fetch('/agent/')).json()).agents[0].id;
 const {session_id}=await send('/sessions/',{agent_id,chat_model_config:{credential_id:made.credential_id??made.id,type:'openai_compatible',model:'my-model',parameters:{contextSize:131072}},model_source:'custom'});
 await send('/chat/',{agent_id,session_id,view_mode:'tocode',input:{role:'user',content:[{type:'text',text:'升级前的问题'}]}});
 await send('/memories',{content:'用户喜欢简短的回答',kind:'preference',scope:'global',source:'manual'});
 await send('/schedule/',{agent_id,name:'升级前的自动化',description:'写一份总结',cron_expression:'0 9 1 1 *',timezone:'Asia/Shanghai',permission_mode:'bypass',enabled:false,chat_model_config:{credential_id:made.credential_id??made.id,type:'openai_compatible',model:'my-model',parameters:{}}});});
 return wait(async()=>{const k=await kept(page);return k.sessions[0]?.messages.some(m=>m[2].includes('升级前写的回答'))&&k},'the seeded chat',30000);}
let cur;
try{
 cur=await start();await cur.page.waitForTimeout(1500);const before=await seed(cur.page);const planned=await tasks(cur.page);console.log('before',JSON.stringify(before),JSON.stringify(planned));if(planned.length!==1)throw Error('no automation seeded');
 if(before.memories.length!==1||before.signedIn[0]!=='fixture-token')throw Error('seeding failed');
 await cur.page.waitForTimeout(1500);await cur.app.close();feedOpen=true;
 console.log('old',ver());cur=await start();
 const st=await wait(async()=>{const s=await cur.page.evaluate(()=>{const w=window.toraWindow;/* before 1.2.1 the download started by itself */if(!w.getUpdateState)return w.getRequiredUpdate();const u=w.getUpdateState();if(u?.status==='available')void w.updateAction('download');return u});return s?.status==='ready'||s?.status==='error'?s:null},'ready',120000);console.log('update page',st.status,st.version);
 if(st.status!=='ready')throw Error('not ready');
 const exited=new Promise(r=>cur.app.process().once('exit',r));cur.page.evaluate(()=>{void window.toraWindow.updateAction(window.toraWindow.getUpdateState?'install-anyway':'install')}).catch(()=>{});
 await Promise.race([exited,new Promise((_,j)=>setTimeout(()=>j(Error('no exit')),90000))]);console.log('old app quit');
 await wait(()=>{try{return ver()===want}catch{return false}},'replaced',60000);await new Promise(r=>setTimeout(r,3000));
 execFileSync('codesign',['--verify','--deep','--strict',A]);console.log('replaced',ver(),'signature ok');
 cur=await start();await cur.page.waitForTimeout(4000);
 console.log('after',JSON.stringify(await cur.page.evaluate(()=>({v:window.toraWindow.getAppVersion(),upd:window.toraWindow.getUpdateState(),body:document.body.innerText.slice(0,120)}))));
 const after=await kept(cur.page);if(JSON.stringify(after)!==JSON.stringify(before)){console.log('after',JSON.stringify(after));throw Error('sign-in, chats or memories differ')}
 console.log('sign-in, chats and memories are the same');
 const now=await tasks(cur.page);console.log('scheduled tasks',JSON.stringify(now));if(JSON.stringify(now)!==JSON.stringify(planned.map(t=>[...t.slice(0,4),t[4]==='bypass'?'auto':t[4]])))throw Error('scheduled tasks differ');if(process.env.SHOT)await cur.page.screenshot({path:process.env.SHOT});
 if(process.env.PERM){const p=await cur.page.evaluate(async()=>window.toraWindow.listPermissions());console.log('permissions',JSON.stringify(p));await cur.page.waitForTimeout(8000);console.log('permissions again',JSON.stringify(await cur.page.evaluate(async()=>window.toraWindow.listPermissions())));}
}finally{await Promise.race([cur?.app.close().catch(()=>{}),new Promise(r=>setTimeout(r,8000))]);console.log('hits',[...new Set(hits)].join(' '));console.log('files',H);srv.closeAllConnections();srv.close();}
process.exit(0);
