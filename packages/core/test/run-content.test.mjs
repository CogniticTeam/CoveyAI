import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const home=mkdtempSync(join(tmpdir(),'covey-run-content-'));process.env.TORA_HOME=home;
after(()=>rmSync(home,{recursive:true,force:true}));
const {describeReply,describeRunEvent,describeSession,describeToolCall,maskForDisplay,MASK}=await import('../src/asapi/run-content.js');
const {registerSecret,resetSecrets}=await import('../src/security.js');
const store=await import('../src/asapi/store.js');
const {askingToolCall,userMsg}=await import('../src/asapi/protocol.js');

const text=value=>({type:'text',text:value});
const call=(id,name,args)=>({type:'tool_call',id,name,input:JSON.stringify(args)});
const image={type:'data',source:{type:'base64',media_type:'image/png',data:'x'}};
const result=(id,name,output=[],state='success')=>({type:'tool_result',id,name,state,output});

test('密钥、令牌、密码在命令、网址和正文里都遮盖',()=>{
 registerSecret('registered-secret-value');
 const cases=[
  ['curl -H "Authorization: Bearer abcdef1234567890xyz" https://example.com','abcdef'],
  ['curl -H "Authorization: Basic dXNlcjpwYXNz" https://example.com','dXNlcjpw'],
  ['export OPENAI_API_KEY=sk-proj-abcdefghijklmnop1234','abcdefgh'],
  ['TOKEN=abc123 npm publish','abc123'],
  ['deploy --password hunter2 --verbose','hunter2'],
  ["deploy --db-password='two words'",'two words'],
  ['mysql -u root -pS3cret db','S3cret'],
  ['curl -u admin:pa55 https://example.com','pa55'],
  ['git clone https://user:tok3n@example.com/a.git','tok3n'],
  ['open https://example.com/?token=qwerty&x=1','qwerty'],
  ['aws AKIAIOSFODNN7EXAMPLE','IOSFODNN'],
  ['echo registered-secret-value','registered'],
  ['密码是 abc12345，请保存','abc12345'],
  ['echo 0123456789abcdef0123456789abcdef','456789ab'],
  ['-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----','MIIabc'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig','eyJ'],
 ];
 for(const [input,secret] of cases){const out=maskForDisplay(input);assert.ok(!out.includes(secret),`${input} → ${out}`);assert.ok(out.includes(MASK),out);}
 resetSecrets();
});

test('普通内容不受影响',()=>{
 for(const input of ['npm run build','这次用了 1200 tokens: 很省','***重点***：先备份','git commit -m "fix login"','mkdir -p src/a','see token usage','https://example.com/a?page=2'])assert.equal(maskForDisplay(input),input);
 assert.equal(maskForDisplay(undefined),'');
});

test('回答取最后一次工具调用之后的文字',()=>{
 assert.equal(describeReply([text('我先看一下文件'),call('1','Read',{path:'a'}),result('1','Read'),{type:'thinking',thinking:'内心'},text('改好了。')]).text,'改好了。');
 assert.equal(describeReply([text('只有这一句'),call('1','Read',{path:'a'}),result('1','Read')]).text,'只有这一句');
});

test('没有回答时数出图片和改动的文件；截图、看图和失败的修改不算',()=>{
 const reply=describeReply([text('开始'),
  call('1','Write',{path:'/w/src/a.js'}),result('1','Write'),call('2','Edit',{path:'src/a.js'}),result('2','Edit'),call('3','Edit',{path:'b.js'}),result('3','Edit',[],'error'),
  result('4','mcp__draw__create',[image,image]),result('5','Computer',[image]),result('6','Read',[image]),result('7','mcp__browser__take_screenshot',[image])]);
 assert.deepEqual(reply,{text:'',images:2,files:['a.js']});
 assert.deepEqual(describeReply([]),{text:'',images:0,files:[]});
 assert.deepEqual(describeReply(null??undefined).files,[]);
});

test('要批准的操作：命令、文件名、网站、应用，参数损坏也不报错',()=>{
 const asked=(name,args)=>describeToolCall(askingToolCall({id:'x',name,args}));
 assert.deepEqual(asked('Bash',{command:'npm run build'}),{name:'Bash',target:'npm run build'});
 assert.equal(asked('Bash',{command:'# 构建\nnpm ci\nnpm run build'}).target,'npm ci …');
 assert.ok(!asked('Bash',{command:'TOKEN=abc123 npm publish'}).target.includes('abc123'));
 assert.equal(asked('Edit',{path:'/Users/x/work/theme.css'}).target,'theme.css');
 assert.equal(asked('Git',{subcommand:'push'}).target,'git push');
 assert.equal(asked('WebFetch',{url:'https://example.com/a?token=1'}).target,'example.com');
 assert.equal(asked('Computer',{action:'click',target_app:'备忘录'}).target,'备忘录');
 assert.deepEqual(describeToolCall({name:'Bash',input:'{"comm'}),{name:'Bash',target:''});
 assert.deepEqual(describeToolCall(undefined),{name:'',target:''});
});

test('标题用对话标题；还是占位名或没有名字时给出第一条问题',()=>{
 const prompt='Summarize the quarterly sales numbers by region';
 assert.deepEqual(describeSession('missing','帮我写一封邮件'),{title:'',prompt:'帮我写一封邮件'});
 mkdirSync(join(home,'asapi/sessions'),{recursive:true});
 const make=(id,name)=>store.saveSessionRecord({id,agent_id:'a',config:{name},state:{},display:[userMsg(prompt)],internal:[],created_at:new Date().toISOString(),updated_at:new Date().toISOString()});
 make('named','季度销售');make('placeholder',prompt.slice(0,24).trim());make('default','新会话');
 assert.equal(describeSession('named').title,'季度销售');
 assert.deepEqual(describeSession('placeholder'),{title:'',prompt});
 assert.equal(describeSession('default').title,'');
});

test('各类事件取到对应的内容',()=>{
 const end=(finished_reason,error)=>({type:'REPLY_END',finished_reason,error});
 assert.equal(describeRunEvent('m',end('completed'),{blocks:[text('答案')]}).text,'答案');
 assert.deepEqual(describeRunEvent('m',end('error',{type:'internal',message:'api_key=abcdefghijklmnop bad'})).error,{type:'internal',message:`api_key=${MASK} bad`});
 assert.equal(describeRunEvent('m',{type:'REQUIRE_USER_CONFIRM',tool_calls:[askingToolCall({id:'1',name:'Bash',args:{command:'ls'}})]}).tool.target,'ls');
 assert.equal(describeRunEvent('m',{type:'CUSTOM',name:'subagent_require_user_confirm',value:{event:{tool_calls:[askingToolCall({id:'1',name:'Write',args:{path:'b.md'}})]}}}).tool.target,'b.md');
 const asked=describeRunEvent('m',{type:'CUSTOM',name:'user_question_requested',value:{questions:[{question:'用哪个？'},{question:'何时？'}]}});
 assert.equal(asked.question,'用哪个？');assert.equal(asked.questions,2);
});
