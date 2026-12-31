// When scheduled tasks are due, how old automations are carried over, and that nothing runs twice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const home = fs.mkdtempSync(join(tmpdir(), 'covey-schedules-'));
process.env.TORA_HOME = home;
const T = await import('../src/asapi/schedule-times.js');
const S = await import('../src/asapi/schedules.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('due times keep the local clock across clock changes and short months', () => {
  const iso = d => d && d.toISOString();
  const r = (c, tz, x = {}) => ({ cron_expression: c, timezone: tz, ...x });
  // spring gap NY 2027-03-14 02:30 -> 03:30 EDT = 07:30Z ; next day 02:30 EDT=06:30Z
  assert.equal(iso(T.nextDue(r('30 2 * * *','America/New_York'),new Date('2027-03-13T08:00Z'))),'2027-03-14T07:30:00.000Z');
  assert.equal(iso(T.nextDue(r('30 2 * * *','America/New_York'),new Date('2027-03-14T07:30Z'))),'2027-03-15T06:30:00.000Z');
  // autumn 2027-11-07 01:30 twice: first 05:30Z, next is 8 Nov 06:30Z
  assert.equal(iso(T.nextDue(r('30 1 * * *','America/New_York'),new Date('2027-11-07T00:00Z'))),'2027-11-07T05:30:00.000Z');
  assert.equal(iso(T.nextDue(r('30 1 * * *','America/New_York'),new Date('2027-11-07T05:30Z'))),'2027-11-08T06:30:00.000Z');
  // 09:00 stays 09:00 local across the change
  assert.equal(iso(T.nextDue(r('0 9 * * *','Europe/Berlin'),new Date('2027-03-27T09:00Z'))),'2027-03-28T07:00:00.000Z');
  assert.equal(iso(T.nextDue(r('0 9 * * *','Asia/Shanghai'),new Date('2026-12-27T01:00Z'))),'2026-12-28T01:00:00.000Z');
  // Lord Howe half-hour gap 2027-10-03 02:00->02:30: 02:15 → 02:45
  assert.equal(T.toLocalTime(T.nextDue(r('15 2 * * *','Australia/Lord_Howe'),new Date('2027-10-02T00:00Z')),'Australia/Lord_Howe'),'2027-10-03T02:45');
  // monthly 31 clamps; weekdays; Feb 29
  assert.deepEqual(T.dueBetween(r('0 8 31 * *','UTC'),new Date('2027-01-01Z'),new Date('2027-05-01Z')).map(iso),['2027-01-31T08:00:00.000Z','2027-02-28T08:00:00.000Z','2027-03-31T08:00:00.000Z','2027-04-30T08:00:00.000Z']);
  assert.equal(T.dueBetween(r('0 8 * * 1-5','UTC'),new Date('2026-12-28Z'),new Date('2027-01-04Z')).length,5);
  assert.equal(iso(T.nextDue(r('0 8 29 2 *','UTC'),new Date('2026-12-28Z'))),'2028-02-29T08:00:00.000Z');
  assert.equal(iso(T.latestDue(r('0 8 * * *','UTC'),new Date('2026-12-01Z'),new Date('2026-12-28T07:00Z'))),'2026-12-27T08:00:00.000Z');
  assert.equal(T.parseLocalTime('2027-02-30T08:00','UTC'),null);
});

test('old automations are carried over; missed, late, offline and overlapping runs happen once or not at all', async () => {
  const old=(id,x)=>({id,created_at:'2026-11-01T00:00:00.000Z',updated_at:'',user_id:'local',agent_id:'a',data:{name:id,description:'d',enabled:true,timezone:'UTC',cron_expression:'0 9 * * *',started_at:'2026-11-01T00:00:00.000Z',ended_at:null,chat_model_config:{model:'m'},stateful:false,permission_mode:'dont_ask',brief:null,...x}});
  fs.writeFileSync(home+'/schedules.json',JSON.stringify([old('daily',{}),old('full',{permission_mode:'bypass'}),old('once',{cron_expression:'0 9 5 11 *'}),old('soon',{cron_expression:'0 9 5 3 *'}),old('done',{cron_expression:'0 9 5 11 *',enabled:false})]));
  fs.writeFileSync(home+'/schedule-runs.json',JSON.stringify({daily:[{session_id:'s0',at:'2026-12-01T09:00:00Z'}]}));
  const by=i=>S.describeSchedules().find(x=>x.id===i);
  assert.equal(by('full').data.permission_mode,'auto');
  assert.equal(by('daily').data.permission_mode,'dont_ask');
  assert.equal(by('once').data.once_at,'2026-11-05T09:00');
  assert.equal(by('soon').data.once_at,'2027-03-05T09:00');
  assert.ok(fs.existsSync(home+'/schedules.before-1.1.14.json'));
  assert.equal(by('daily').last_run.session_id,'s0');
  const fires=[];
  let online=true,paused=false,n=0;
  S.setScheduleFireHandler((s,o)=>{const sid='sess'+(++n);
  fires.push([s.id,!!o.catchUpFrom]);o.begin(sid);return sid;});
  S.setScheduleConditions({online:()=>online,paused:()=>paused});
  await S.evaluateSchedules(new Date());
  assert.equal(fires.length,0);
  assert.equal(by('once').last_run.status,'missed');
  assert.equal(by('once').data.enabled,false);
  for(const i of ['full','once','soon','done'])S.deleteSchedule(i);
  const at=s=>new Date(s),ev=s=>S.evaluateSchedules(at(s));
  await ev('2027-01-05T09:00:10Z');
  assert.equal(fires.length,1);
  await ev('2027-01-05T09:00:30Z');
  assert.equal(fires.length,1);
  // still running next day → waits, then runs once
  await ev('2027-01-06T09:00:10Z');
  assert.equal(fires.length,1);
  assert.equal(by('daily').waiting,'busy');
  S.noteRunProgress('sess1','needs_action');
  S.noteRunProgress('sess1','completed');
  assert.equal(S.listRuns('daily')[0].status,'completed');
  await ev('2027-01-06T10:00:10Z');
  assert.deepEqual(fires[1],['daily',true]);
  S.noteRunProgress('sess2','failed','no');
  assert.equal(S.listRuns('daily')[0].error,'no');
  // asleep for a week: one catch-up only
  await ev('2027-01-14T11:00:00Z');
  assert.equal(fires.length,3);
  S.noteRunProgress('sess3','completed');
  await ev('2027-01-14T11:01:00Z');
  assert.equal(fires.length,3);
  // 13h late → missed
  await ev('2027-01-15T22:30:00Z');
  assert.equal(fires.length,3);
  assert.equal(S.listRuns('daily')[0].status,'missed');
  online=false;
  await ev('2027-01-16T09:00:10Z');
  assert.equal(fires.length,3);
  assert.equal(by('daily').waiting,'offline');
  online=true;
  await ev('2027-01-16T09:02:00Z');
  assert.equal(fires.length,4);
  assert.equal(fires[3][1],false);
  assert.deepEqual(await S.runScheduleNow('daily'),{busy:true});
  S.noteRunProgress('sess4','stopped');
  assert.ok((await S.runScheduleNow('daily')).sessionId);
  assert.throws(()=>S.updateSchedule('daily',{once_at:'2020-01-01T00:00'}));
  S.updateSchedule('daily',{enabled:false});
  await ev('2027-02-16T09:00:10Z');
  assert.equal(fires.length,5);
  S.updateSchedule('daily',{enabled:true});
  assert.ok(by('daily').next_run_at);
  fs.writeFileSync(home+'/schedules.json','{bad');
  assert.deepEqual(S.listSchedules(),[]);
  assert.ok(fs.readdirSync(home).some(f=>f.includes('schedules.json.corrupt')));
});
