import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const home=mkdtempSync(join(tmpdir(),'covey-run-attention-'));process.env.TORA_HOME=home;
after(()=>rmSync(home,{recursive:true,force:true}));
const {classifyRunEvent,onRunAttention}=await import('../src/asapi/run-attention.js');
const bridge=await import('../src/asapi/bridge.js');
const server=await import('../src/asapi/server.js');

test('回复收尾按原因分成完成、失败和用户主动停止',()=>{
 assert.deepEqual(classifyRunEvent({type:'REPLY_END',reply_id:'r1',finished_reason:'completed'}),{kind:'completed',key:'end:r1',reason:'completed'});
 assert.equal(classifyRunEvent({type:'REPLY_END',reply_id:'r1',finished_reason:'error'}).kind,'failed');
 assert.equal(classifyRunEvent({type:'REPLY_END',reply_id:'r1',finished_reason:'exceed_max_iters'}).kind,'failed');
 assert.equal(classifyRunEvent({type:'REPLY_END',reply_id:'r1',finished_reason:'interrupted'}).kind,'resolved','用户自己停止的不算失败');
});

test('权限确认、提问和子代理确认都算需要处理，作答后转为已处理',()=>{
 const confirm=classifyRunEvent({type:'REQUIRE_USER_CONFIRM',reply_id:'r',tool_calls:[{id:'b'},{id:'a'}]});
 assert.deepEqual(confirm,{kind:'needs_action',action:'approval',key:'confirm:r:a,b'});
 assert.deepEqual(classifyRunEvent({type:'CUSTOM',name:'user_question_requested',value:{ask_id:'q1',questions:[{question:'私密问题'}]}}),
  {kind:'needs_action',action:'question',key:'question:q1'});
 assert.equal(classifyRunEvent({type:'CUSTOM',name:'subagent_require_user_confirm',value:{worker_session_id:'w',reply_id:'r'}}).action,'approval');
 for(const name of ['user_question_answered','user_question_cancelled','subagent_user_confirm_result','confirm_invalidated'])
  assert.equal(classifyRunEvent({type:'CUSTOM',name,value:{}}).kind,'resolved',name);
 assert.equal(classifyRunEvent({type:'USER_CONFIRM_RESULT',reply_id:'r'}).kind,'resolved');
});

test('流式增量和其他事件不产生通知',()=>{
 for(const type of ['REPLY_START','TEXT_BLOCK_DELTA','TOOL_CALL_START','MODEL_CALL_END'])assert.equal(classifyRunEvent({type}),null);
 assert.equal(classifyRunEvent({type:'CUSTOM',name:'state_updated',value:{}}),null);
 assert.equal(classifyRunEvent({type:'CUSTOM',name:'user_question_requested',value:{}}),null,'没有 ask_id 无法去重，不通知');
});

test('会话总线上的事件带着会话 id 送给订阅者，内容要主动取才有',()=>{
 const seen=[];const off=onRunAttention(notice=>seen.push(notice));
 const unsubscribe=bridge.subscribe('attention-session',()=>{});
 bridge.pushCustomToLeaderBus('attention-session','user_question_requested',{ask_id:'ask-1',questions:[{question:'不该出现在日志里'}]});
 bridge.pushCustomToLeaderBus('attention-session','team_updated',{});
 off();unsubscribe?.();
 bridge.pushCustomToLeaderBus('attention-session','user_question_requested',{ask_id:'ask-2'});
 assert.equal(seen.length,1);
 const {content,...notice}=seen[0];
 assert.deepEqual(notice,{sessionId:'attention-session',agentId:null,kind:'needs_action',action:'question',key:'question:ask-1'});
 assert.ok(!JSON.stringify(seen).includes('不该出现'),'打印或序列化事件不会带出正文');
 assert.equal(content().question,'不该出现在日志里');
 assert.equal(server.onRunAttention,onRunAttention,'桌面端从 server.js 取同一个订阅入口');
});

test('一个订阅者抛错不影响其他订阅者和任务本身',()=>{
 const seen=[];const offA=onRunAttention(()=>{throw new Error('boom');});const offB=onRunAttention(n=>seen.push(n.kind));
 const unsubscribe=bridge.subscribe('attention-session-2',()=>{});
 assert.doesNotThrow(()=>bridge.pushCustomToLeaderBus('attention-session-2','user_question_requested',{ask_id:'x'}));
 offA();offB();unsubscribe?.();
 assert.deepEqual(seen,['needs_action']);
});
