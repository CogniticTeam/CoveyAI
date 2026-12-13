import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const home=mkdtempSync(join(tmpdir(),'covey-session-pins-'));process.env.TORA_HOME=home;
const store=await import('../src/asapi/store.js');
const {startASAPIServer}=await import('../src/asapi/server.js');
const server=await startASAPIServer({port:0}),base='http://127.0.0.1:'+server.address().port;
after(async()=>{server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));rmSync(home,{recursive:true,force:true});});
const call=async(path,method='GET',body)=>{const res=await fetch(base+path,{method,headers:{'content-type':'application/json'},body:body&&JSON.stringify(body)});return {status:res.status,body:await res.json()};};

test('置顶写入会话记录、不改变最近活动时间，取消后清除并在重新读取时保持',async()=>{
 const agent=(await call('/agent/')).body.agents[0];
 const made=(await call('/sessions/','POST',{agent_id:agent.id})).body;
 const id=made.session_id,path='/sessions/'+id+'?agent_id='+agent.id;
 const before=store.loadSessionRecord(id).updated_at;
 await new Promise(resolve=>setTimeout(resolve,15));

 const pinned=await call(path,'PATCH',{pinned:true});
 assert.equal(pinned.status,200);
 assert.match(pinned.body.config.pinned_at,/^\d{4}-\d\d-\d\dT/);
 assert.equal(pinned.body.updated_at,before,'置顶不应把对话当作新活动');
 // 重复置顶保留最初的置顶时间，列表顺序才稳定。
 const again=await call(path,'PATCH',{pinned:true});
 assert.equal(again.body.config.pinned_at,pinned.body.config.pinned_at);

 // 模拟重启：从磁盘重新读取。
 assert.equal(store.loadSessionRecord(id).config.pinned_at,pinned.body.config.pinned_at);
 const listed=(await call('/sessions/?agent_id='+agent.id)).body.sessions.find(view=>view.session.id===id);
 assert.equal(listed.session.config.pinned_at,pinned.body.config.pinned_at);

 const unpinned=await call(path,'PATCH',{pinned:false});
 assert.equal(unpinned.status,200);
 assert.equal('pinned_at' in unpinned.body.config,false);
 assert.equal(unpinned.body.updated_at,before);
 assert.equal('pinned_at' in store.loadSessionRecord(id).config,false);
});

test('置顶参数必须是布尔值，改名等其他修改仍会更新活动时间',async()=>{
 const agent=(await call('/agent/')).body.agents[0];
 const id=(await call('/sessions/','POST',{agent_id:agent.id})).body.session_id,path='/sessions/'+id+'?agent_id='+agent.id;
 assert.equal((await call(path,'PATCH',{pinned:'yes'})).status,400);
 assert.equal('pinned_at' in store.loadSessionRecord(id).config,false);
 const before=store.loadSessionRecord(id).updated_at;
 await new Promise(resolve=>setTimeout(resolve,15));
 const renamed=await call(path,'PATCH',{name:'Pinned rename',pinned:true});
 assert.equal(renamed.body.config.name,'Pinned rename');
 assert.ok(renamed.body.config.pinned_at);
 assert.notEqual(renamed.body.updated_at,before);
 assert.equal((await call('/sessions/missing?agent_id='+agent.id,'PATCH',{pinned:true})).status,404);
});
