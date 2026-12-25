// 密钥识别：正反样本集、流式输出不闪明文、长文本不卡顿。
// 样本里的“密钥”都在运行时随机生成，仓库里不出现像真的一样的字符串。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {findSecrets,maskDeep,maskSecrets,maskStreaming,maskValue,MASK} from '../src/secret-text.js';

const pick=(set,n)=>Array.from(randomBytes(n),byte=>set[byte%set.length]).join('');
const LOW='abcdefghijklmnopqrstuvwxyz',UP=LOW.toUpperCase(),NUM='0123456789';
/** 每一类字符至少出现一次，避免随机样本偶尔缺数字。 */
const mix=(n,sets=[LOW,UP,NUM])=>sets.map(set=>pick(set,1)).join('')+pick(sets.join(''),n-sets.length);
const hex=n=>'a1'+pick('0123456789abcdef',n-2);
const b64=n=>mix(n,[LOW,UP,NUM,'+']);
const pem=(type='PRIVATE KEY')=>[['-----BEGIN',`${type}-----`].join(' '),...Array.from({length:6},()=>b64(64)),b64(38)+'==',['-----END',`${type}-----`].join(' ')].join('\n');

/** [名称, 生成 [文本, 必须遮住的部分]] */
const POSITIVE={
 'OpenAI 旧式':()=>{const k='sk-'+mix(48);return [`export OPENAI_API_KEY=${k}`,k];},
 'OpenAI project':()=>{const k='sk-proj-'+mix(60)+'_'+mix(60);return [`用这个 ${k} 就行`,k];},
 'Anthropic':()=>{const k='sk-ant-api03-'+mix(80)+'-'+mix(8);return [`key: "${k}"`,k];},
 'DeepSeek':()=>{const k='sk-'+hex(32);return [`我的key是${k}，帮我测试`,k];},
 'OpenRouter':()=>{const k='sk-or-v1-'+hex(64);return [k,k];},
 'AWS 一对':()=>{const id='AKIA'+pick(UP+'234567',16),s=mix(40,[LOW,UP,NUM,'/+']);return [`${id}\n${s}`,id,s];},
 'AWS 配置文件':()=>{const s=mix(40,[LOW,UP,NUM,'/']);return [`aws_secret_access_key = ${s}`,s];},
 '腾讯云':()=>{const id='AKID'+mix(32),s=mix(32);return [`SecretId: ${id}\nSecretKey: ${s}`,id,s];},
 '腾讯云无标签':()=>{const id='AKID'+mix(32),s=mix(32);return [`${id}\n${s}`,id,s];},
 '阿里云':()=>{const id='LTAI'+mix(20),s=mix(30);return [`AccessKey ID ${id}\nAccessKey Secret ${s}`,id,s];},
 'Google':()=>{const k='AIza'+mix(35);return [`https://maps.googleapis.com/x?key=${k}&v=3`,k];},
 'GitHub':()=>{const k='ghp_'+mix(36);return [`git clone https://${k}@github.com/a/b`,k];},
 'GitHub 细粒度':()=>{const k='github_pat_'+mix(22)+'_'+mix(59);return [`token ${k}`,k];},
 'GitLab':()=>{const k='glpat-'+mix(20);return [k,k];},
 'Slack':()=>{const k=`xoxb-${pick(NUM,12)}-${pick(NUM,12)}-${mix(24)}`;return [`SLACK=${k}`,k];},
 'Slack Webhook':()=>{const k=`T${mix(9)}/B${mix(9)}/${mix(24)}`;return [`https://hooks.slack.com/services/${k}`,k];},
 'Stripe':()=>{const k='sk_live_'+mix(24);return [`stripe.api_key = '${k}'`,k];},
 'Stripe Markdown 转义':()=>{const k=mix(24);return [`sk\\_live\\_${k}`,k];},
 'JWT':()=>{const k=`eyJ${mix(33)}.eyJ${mix(60)}.${mix(43)}`;return [`token=${k}`,k];},
 'Bearer':()=>{const k=mix(40);return [`curl -H "Authorization: Bearer ${k}" https://a.com`,k];},
 'Basic':()=>{const k=mix(24)+'==';return [`Authorization: Basic ${k}`,k];},
 'PEM':()=>{const k=pem();return [`私钥如下\n${k}\n请保存`,...k.split('\n').slice(1,-1)];},
 'PEM RSA 未贴全':()=>{const k=pem('RSA PRIVATE KEY').split('\n').slice(0,-2);return [k.join('\n'),...k.slice(1)];},
 'PEM 写在 JSON 里':()=>{const k=pem();return [JSON.stringify({private_key:k}),...k.split('\n').slice(1,-1)];},
 'Postgres':()=>{const k=mix(12);return [`postgres://admin:${k}@db.internal:5432/app`,k];},
 'MongoDB':()=>{const k=mix(10)+'!';return [`mongodb+srv://root:${k}@cluster0.x.mongodb.net/?retryWrites=true`,k];},
 'Redis 无用户名':()=>{const k=mix(16);return [`REDIS_URL=redis://:${k}@127.0.0.1:6379`,k];},
 'Cookie':()=>{const k=mix(40);return [`Cookie: theme=dark; session=${k}; lang=zh`,k];},
 'Set-Cookie':()=>{const k=hex(32);return [`Set-Cookie: sid=${k}; Path=/; HttpOnly`,k];},
 '中文密码':()=>{const k=mix(9);return [`密码：${k}`,k];},
 '中文密码换行':()=>{const k=mix(9)+'#';return [`数据库密码：\n${k}`,k];},
 '中文“密码是”':()=>{const k=mix(8);return [`登录密码是${k}，账号是 admin`,k];},
 '中文数字密码':()=>{const k=pick(NUM,8);return [`密码:${k}`,k];},
 '中文密钥带备注':()=>{const k=mix(32);return [`API 密钥（测试）：${k}`,k];},
 '繁体':()=>{const k=mix(24);return [`金鑰： ${k}`,k];},
 'password=':()=>{const k=mix(10)+'@1';return [`password=${k}`,k];},
 'JSON password':()=>{const k=mix(12);return [`{"user":"a","password":"${k}","port":3306}`,k];},
 '转义 JSON':()=>{const k=mix(20);return [`"{\\"api_key\\": \\"${k}\\"}"`,k];},
 'YAML':()=>{const k=mix(24);return [`database:\n  password: ${k}\n  host: x`,k];},
 'Markdown 表格':()=>{const k=mix(14);return [`| password | ${k} |`,k];},
 'Markdown 粗体标签':()=>{const k=mix(20);return [`**Token**: \`${k}\``,k];},
 '命令行参数':()=>{const k=mix(12);return [`deploy --password ${k} --verbose`,k];},
 'mysql -p':()=>{const k=mix(10);return [`mysql -u root -p${k} shop`,k];},
 'curl -u':()=>{const k=mix(12);return [`curl -u admin:${k} https://a.com`,k];},
 'env 变量':()=>{const k=mix(32);return [`FEISHU_APP_SECRET=${k}`,k];},
 'UUID 形密钥':()=>{const k=randomUUID();return [`ARK_API_KEY=${k}`,k];},
 '链接里的 token':()=>{const k=mix(32);return [`https://a.com/cb?access_token=${k}&state=1`,k];},
 '智谱':()=>{const k=hex(32)+'.'+mix(16);return [k,k];},
 'HuggingFace':()=>{const k='hf_'+mix(34);return [k,k];},
 'Telegram':()=>{const k=pick('123456789',10)+':AA'+mix(33);return [`bot ${k}`,k];},
};

const sha=text=>createHash('sha1').update(text).digest('hex');
const NEGATIVE={
 'Git 提交号':()=>`fix in ${sha('a')} (short ${sha('b').slice(0,7)})`,
 'git log':()=>`commit ${sha(randomUUID())}\nAuthor: A <a@b.com>`,
 'UUID':()=>`session ${randomUUID()} finished`,
 'SHA-256':()=>`sha256:${hex(64)}`,
 'integrity':()=>`"integrity": "sha512-${b64(86)}=="`,
 'MD5 校验':()=>`md5sum: ${hex(32)}  file.zip`,
 '路径':()=>'/Users/me/project/packages/core/src/secret-text.js:120',
 'Windows 路径':()=>'C:\\Users\\me\\AppData\\Local\\token2.json',
 'base64 图片':()=>`![x](data:image/png;base64,${b64(4000)}==)`,
 '占位 sk-xxx':()=>'OPENAI_API_KEY=sk-xxxxxxxxxxxxxxxxxxxxxxxx',
 '占位 your-':()=>'api_key: "your-api-key-here"',
 '占位尖括号':()=>'Authorization: Bearer <YOUR_TOKEN>',
 '占位变量':()=>'curl -H "Authorization: Bearer $OPENAI_API_KEY"',
 '占位模板':()=>'password: ${{ secrets.DB_PASSWORD }}',
 '文档里的 AWS 示例':()=>'AKIAIOSFODNN7EXAMPLE',
 '连接串占位':()=>'postgres://user:password@localhost:5432/db',
 '类型声明':()=>'interface Login { username: string; password: string; token?: string }',
 '代码取值':()=>'const token = config.auth.token2; const key = process.env.API_KEY;',
 '函数调用':()=>'const secret = getSecret("db1"); password = hashPassword(input1)',
 'tokens 计数':()=>'max_tokens: 4096, tokens: 128000，用了 1200 tokens',
 '密码规则':()=>'密码长度为 8-16 位，必须包含大小写字母和数字',
 '密码说明':()=>'密码：6 位以上；忘记密码请点击重置',
 '英文密码说明':()=>'Password: must be at least 8 characters. The password is required.',
 '键盘':()=>'Keyboard: MX Keys 2024; monkey: chimpanzee',
 'React key':()=>'<li key={item.id}> key: "user-profile-card-2"',
 '缓存键':()=>'cache key: session:list:page:2',
 'sk 开头的包名':()=>'pip install sk-learn-tutorial-part-2 && sk-video',
 'risk-':()=>'risk-assessment-framework-2024-final-version',
 '普通网址':()=>'https://example.com/a/b?page=2&sort=created_at&id=1234567890',
 '本地端口':()=>'http://localhost:3000/chat?new=1 和 http://127.0.0.1:5173',
 '邮箱':()=>'联系 https://mastodon.social/@name 或 name123@example.com',
 'npm 版本':()=>'react@19.2.6 vite@8.0.12 @radix-ui/react-dialog@1.1.15',
 'docker 用户':()=>'docker run -u 1000:1000 -v /a:/b image',
 'mkdir -p':()=>'mkdir -p src/components && mysql --version',
 'CSS':()=>'color:#1f2329;--primary-soft:rgb(0 0 0/0.04);grid-template-columns:repeat(2,1fr)',
 'Bearer 讲解':()=>'Bearer authentication sends a token. 使用 Bearer 认证。',
 'Cookie 讲解':()=>'Cookie: a small piece of data the browser stores',
 'PEM 讲解':()=>'私钥文件以 `-----BEGIN PRIVATE KEY-----` 开头，后面是 base64 内容。请不要发给别人，也不要提交到仓库。',
 '公钥':()=>`-----BEGIN PUBLIC KEY-----\n${b64(64)}\n-----END PUBLIC KEY-----`,
 'ssh 公钥':()=>`ssh-ed25519 ${b64(68)} me@mac`,
 '时间':()=>'token 过期时间：2026-12-23T14:42:33Z，secret rotated 2026-12-01',
 '已打码':()=>'api_key=sk-a••••••9f3c password=****** token=abc***xyz',
 '中文':()=>'令牌的作用是证明身份，密钥管理很重要，秘密花园是一本书',
 '订单号':()=>'订单号 202612231442330001，快递 SF1234567890123',
 'k8s':()=>'pod/api-7d9f8b6c5d-x2x9k   1/1   Running',
 'diff 头':()=>'index 1a2b3c4..5d6e7f8 100644\n--- a/src/key.ts\n+++ b/src/key.ts',
 'Swift 代码':()=>'textContentType(method == .password ? .password : .newPassword); var authorization: ASAuthorizationController?',
 'JS 代码':()=>'hashPassword: hashPassword2, credentials.filter(credential=>credential.id===id), PWD: "/some/file/path"',
 'localStorage 键':()=>"const KEY = 'tora:system-message-notifications:v1'; token: 'app:notice:v1'",
 '普通回答':()=>'可以先运行 `npm run build`，再检查 dist 目录；如果失败，把错误贴给我。',
};

test('正样本全部遮住，反样本保持原样；打印命中率和误判率',()=>{
 const rounds=200,misses={},alarms={};let hit=0,total=0,wrong=0,clean=0;
 for(let i=0;i<rounds;i++){
  for(const [name,make] of Object.entries(POSITIVE)){const [text,...secrets]=make();total+=1;const out=maskSecrets(text);if(secrets.every(secret=>!out.includes(secret)))hit+=1;else misses[name]??=`${text} → ${out}`;}
  for(const [name,make] of Object.entries(NEGATIVE)){const text=make();clean+=1;const out=maskSecrets(text);if(out!==text){wrong+=1;(alarms[name]??={n:0,out}).n+=1;}}
 }
 console.log(`正样本 ${Object.keys(POSITIVE).length} 类 × ${rounds}：命中 ${(hit/total*100).toFixed(2)}%；反样本 ${Object.keys(NEGATIVE).length} 类 × ${rounds}：误判 ${(wrong/clean*100).toFixed(2)}%`);
 assert.deepEqual({misses,alarms},{misses:{},alarms:{}});
});

test('遮住后没有残留超过 4 位的连续明文',()=>{
 for(const [name,make] of Object.entries(POSITIVE)){
  const [text,...secrets]=make(),out=maskSecrets(text);
  for(const secret of secrets)for(let i=0;i+5<=secret.length;i++){const part=secret.slice(i,i+5);assert.ok(!out.includes(part)||text.replaceAll(secret,'').includes(part),`${name}: ${part} 留在 ${out}`);}
 }
});

test('遮盖样式：长密钥留首尾，短的和密码不留',()=>{
 assert.equal(maskValue('sk-abcdefghijklmnopqrst1234'),`sk-a${MASK}1234`);
 assert.equal(maskValue('sk-abcdefghijklmnopqrst1234','',{tail:false}),`sk-a${MASK}`);
 assert.equal(maskValue('sk-abcdefghij1'),`sk-${MASK}`);
 assert.equal(maskValue('abc12345'),MASK);
 assert.equal(maskValue('a-very-long-password-12345678','password'),MASK);
});

test('流式输出：任何一步都不出现明文，内容只增不改，结束后与整段一致',()=>{
 for(const [name,make] of Object.entries(POSITIVE)){
  const [body,...secrets]=make(),text=`好的，先看这里：\n${body}\n以上就是全部内容。`;
  let last='';
  for(let at=1;at<=text.length;at++){
   const out=maskStreaming(text.slice(0,at));
   assert.ok(out.startsWith(last),`${name} 第 ${at} 步改动了已显示的内容：${JSON.stringify(last.slice(-30))} → ${JSON.stringify(out.slice(-40))}`);
   last=out;
   for(const secret of secrets){const head=secret.slice(0,Math.min(10,secret.length));assert.ok(!out.includes(head)||head.length<9,`${name} 第 ${at} 步露出 ${head}`);}
  }
  assert.ok(maskSecrets(text).startsWith(last),name);
 }
 assert.equal(maskStreaming('普通的一句话，没有'),'普通的一句话，没有');
 assert.equal(maskStreaming('run npm'),'run ');
});

test('标题截断的半截密钥也遮住；普通标题不变',()=>{
 for(const text of ['我的密钥 sk-abcdefgh12','ghp_Abc12345…','用 AKIAABCD1234'])assert.ok(maskSecrets(text,{clipped:true}).includes(MASK),text);
 for(const text of ['sk-learn 入门','修复登录','Google AI 简介'])assert.equal(maskSecrets(text,{clipped:true}),text);
});

test('JSON 按键名判断，未改动的部分保持原引用',()=>{
 const key='sk-'+mix(40),input={command:`echo ${key}`,env:{DB_PASSWORD:'hunter22!',PORT:3000,password:12345678},list:[{token:mix(24)},'plain'],keep:{a:1}};
 const out=maskDeep(input);
 assert.ok(!JSON.stringify(out).includes(key));assert.equal(out.env.DB_PASSWORD,MASK);assert.equal(out.env.password,MASK);assert.equal(out.env.PORT,3000);
 assert.notEqual(out.list[0].token,input.list[0].token);assert.equal(out.keep,input.keep);assert.equal(input.env.DB_PASSWORD,'hunter22!');
 const plain={path:'/a/b.js',content:'hello'};assert.equal(maskDeep(plain),plain);
});

test('PEM 遮盖后行数不变，diff 和行号不会错位',()=>{
 const text=pem().split('\n').map((line,i)=>`${String(i+1).padStart(6)}\t${line}`).join('\n');
 const out=maskSecrets(text);assert.equal(out.split('\n').length,text.split('\n').length);assert.match(out,/^ {5}1\t-----BEGIN PRIVATE KEY-----$/m);
});

test('长文本与恶意输入不会卡住',()=>{
 const measure=text=>{const at=performance.now();findSecrets(text);return performance.now()-at;};
 const prose=Array.from({length:4000},(_,i)=>`第 ${i} 段：run \`npm run build\`, token usage 1200, https://example.com/a?page=${i} password policy.\n`).join('');
 const evil={普通长文:prose,连续a:'a'.repeat(300000),'连续-':'-'.repeat(300000),'连续sk-':'sk-'.repeat(100000),'连续BEGIN':'-----BEGIN PRIVATE KEY-----'.repeat(8000),'BEGIN加正文':('-----BEGIN PRIVATE KEY-----\n'+'A'.repeat(64)+'\n').repeat(3000),连续scheme:'a://'.repeat(75000),连续冒号:'a://b:'.repeat(50000),
  连续password:'password '.repeat(33000),'password空格':'password'+' '.repeat(300000),连续eyJ:'eyJaaaaaaaa.'.repeat(25000),连续Cookie:'Cookie: a='.repeat(30000),连续mysql:'mysql '.repeat(50000),连续问号:'?a='.repeat(100000),base64:b64(400000),连续AKIA:'AKIA'.repeat(75000),密码:'密码（'.repeat(100000)};
 for(const [name,text] of Object.entries(evil)){const ms=Math.min(measure(text),measure(text));console.log(`  ${name} ${(text.length/1000).toFixed(0)}k 字符：${ms.toFixed(1)} ms`);assert.ok(ms<600,`${name} 用了 ${ms} ms`);}
});
