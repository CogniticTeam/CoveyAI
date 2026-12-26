import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,renameSync,unlinkSync,symlinkSync,readFileSync,realpathSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

const home=realpathSync(mkdtempSync(join(tmpdir(),'covey-review-test-')));process.env.TORA_HOME=join(home,'data');
const{reviewChanges,reviewFile}=await import('../src/asapi/review.js');
const{snapshot}=await import('../src/tools/checkpoint.js');
after(()=>rmSync(home,{recursive:true,force:true}));
const lines=(from,to)=>Array.from({length:to-from+1},(_,i)=>String(from+i)).join('\n')+'\n';
const git=(cwd,...args)=>execFileSync('git',['-c','user.email=t@t.invalid','-c','user.name=t',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']});
const by=list=>Object.fromEntries(list.files.map(file=>[file.path,file]));
const change=cwd=>{
 writeFileSync(join(cwd,'a.txt'),lines(1,50).replace('\n20\n','\ntwenty\n'));renameSync(join(cwd,'move.txt'),join(cwd,'moved.txt'));unlinkSync(join(cwd,'gone.txt'));
 writeFileSync(join(cwd,'pic.bin'),Buffer.from([1,0,2,3]));writeFileSync(join(cwd,'新 文件.txt'),'one\ntwo');
};
const project=name=>{const cwd=join(home,name);mkdirSync(join(cwd,'sub'),{recursive:true});writeFileSync(join(cwd,'a.txt'),lines(1,50));writeFileSync(join(cwd,'move.txt'),lines(100,160));writeFileSync(join(cwd,'gone.txt'),'bye\n');writeFileSync(join(cwd,'sub','same.txt'),'same\n');return cwd;};

test('Git: new, changed, deleted, renamed and binary files are listed and the repository is left as it was',async()=>{
 const cwd=project('git');git(cwd,'init','-q');git(cwd,'add','.');git(cwd,'commit','-qm','i');git(cwd,'config','diff.noprefix','true');git(cwd,'config','color.diff','always');change(cwd);
 const state=()=>[readFileSync(join(cwd,'.git/index')).toString('base64'),git(cwd,'count-objects','-v'),git(cwd,'status','--porcelain')];const before=state();
 const record={id:'git',config:{cwd}},list=await reviewChanges(record),files=by(list);
 assert.equal(list.source,'git');assert.equal(list.root,cwd);assert.equal(list.total,5);
 assert.deepEqual(files['a.txt'],{path:'a.txt',status:'modified',added:1,removed:1});
 assert.equal(files['moved.txt'].status,'renamed');assert.equal(files['moved.txt'].old_path,'move.txt');assert.equal(files['gone.txt'].status,'deleted');assert.equal(files['gone.txt'].removed,1);
 assert.equal(files['pic.bin'].binary,true);assert.equal(files['pic.bin'].status,'added');assert.equal(files['新 文件.txt'].added,2);assert.equal(list.added,3);
 const patch=await reviewFile(record,'a.txt');assert.match(patch.patch,/^@@ -17,7 \+17,7 @@/);assert.match(patch.patch,/\n-20\n\+twenty\n/);
 assert.match((await reviewFile(record,'新 文件.txt')).patch,/^@@ -0,0 \+1,2 @@\n\+one\n\+two/);assert.equal((await reviewFile(record,'pic.bin')).binary,true);
 assert.equal((await reviewFile(record,'moved.txt','move.txt')).patch,'','a pure rename has no lines to show');assert.match((await reviewFile(record,'gone.txt')).patch,/-bye/);
 assert.deepEqual(state(),before);
 const inside=await reviewChanges({id:'git',config:{cwd:join(cwd,'sub')}});assert.equal(inside.total,5,'a subfolder sees the whole repository');assert.equal(inside.cwd,join(cwd,'sub'));
});

test('Git without a commit, nested repositories and a very large patch',async()=>{
 const cwd=project('fresh');git(cwd,'init','-q');mkdirSync(join(cwd,'nested'));git(join(cwd,'nested'),'init','-q');
 writeFileSync(join(cwd,'big.txt'),'0123456789\n'.repeat(300_000));
 const record={id:'fresh',config:{cwd}},files=by(await reviewChanges(record));
 assert.equal(files['a.txt'].status,'added');assert.equal(files['big.txt'].added,300_000);assert.equal(files.nested?.repository??true,true);
 const big=await reviewFile(record,'big.txt');assert.equal(big.truncated,true);assert.ok(big.patch.length<=2_000_000);assert.match(big.patch,/\n\+0123456789$/);
});

test('without Git the earliest snapshot is the base; hidden files come from the conversation; nothing outside is read',async()=>{
 const cwd=project('plain');snapshot(cwd,{sessionId:'plain',turn:1});await sleep(20);change(cwd);snapshot(cwd,{sessionId:'plain',turn:2});writeFileSync(join(cwd,'.env.example'),'A=1\n');symlinkSync('/etc/hosts',join(cwd,'link'));
 const record={id:'plain',config:{cwd},display:[{role:'assistant',content:[{type:'tool_call',id:'w',name:'Write',input:JSON.stringify({path:'.env.example'})},{type:'tool_result',id:'w',state:'success',metadata:{diff:'--- /dev/null\n+++ b/.env.example\n@@ -0,0 +1,1 @@\n+A=1'}}]}]};
 const list=await reviewChanges(record),files=by(list);
 assert.equal(list.source,'checkpoint');assert.ok(Date.parse(list.base_at));assert.equal(list.total,6);
 assert.deepEqual(files['a.txt'],{path:'a.txt',status:'modified',added:1,removed:1});assert.equal(files['moved.txt'].old_path,'move.txt');assert.equal(files['gone.txt'].removed,1);assert.equal(files['pic.bin'].binary,true);assert.equal(files['.env.example'].status,'added');
 assert.match((await reviewFile(record,'a.txt')).patch,/^@@ -17,7 \+17,7 @@[^\n]*\n[\s\S]*\n-20\n\+twenty/);assert.match((await reviewFile(record,'.env.example')).patch,/\+A=1/);
 assert.equal((await reviewFile(record,'../git/a.txt')).missing,true);assert.equal((await reviewFile(record,'link')).missing,true);
 assert.equal(readdirSync(cwd).includes('.git'),false);
});

test('no Git and no snapshot falls back to the recorded edits, then to a reason',async()=>{
 const cwd=project('bare'),turn=diff=>({role:'assistant',content:[{type:'tool_call',id:'e',name:'Edit',input:JSON.stringify({path:'a.txt'})},{type:'tool_result',id:'e',state:'success',metadata:{diff}}]});
 assert.equal((await reviewChanges({id:'bare',config:{cwd}})).error_code,'not_git_repository');assert.equal((await reviewChanges({id:'bare',config:{}})).error_code,'no_workspace');
 const record={id:'bare',config:{cwd},display:[turn('@@ -1 +1 @@\n-1\n+old'),turn('@@ -1,2 +1,2 @@\n-1\n+new\n 2')]},list=await reviewChanges(record);
 assert.equal(list.source,'session');assert.deepEqual(by(list)['a.txt'],{path:'a.txt',status:'modified',added:1,removed:1,recorded:true});assert.match((await reviewFile(record,'a.txt')).patch,/\+new/);
});
