const fs=require('fs'),vm=require('vm'),path=require('path').join(__dirname,'../apps-script/');
const cards=[Array(14).fill('h')]; for(let i=1;i<=64;i++)cards.push([i,'鼎卦','☲☴','鳳凰','智慧與承載','才華展現','空有其表、不堪重負','','','','','','https://x/'+i+'.png','']);
function mk(o={}){
 const sheets={Parameters:[['OPENROUTER_API_KEY','k'],['LINE_CHANNEL_ACCESS_TOKEN','t'],['FREE_MODELS',o.models||'m1:free,m2:free'],['FREE_DAILY',3],['PAID_PER_READ',1],['AI_AGENT_1_KEYWORD','free'],['AI_AGENT_1_NAME','諸葛孔明 (Zhuge Liang) - 臥龍先生'],['AI_AGENT_1_PERSONALITY','p'],['AI_AGENT_2_NAME','Gandalf (甘道夫)'],['AI_AGENT_2_PERSONALITY','p'],...(o.params||[])],
 '64Cards':cards,Logs:[],UserPreferences:[['h'],...(o.nopref?[]:[['U1','agent1']])],UserPoints:[['userId'],['U1',o.points??5,o.used??0,new Date()]],
 FlexTemplate:[['h'],['card_template','','',fs.readFileSync(path+'templates/card_template.json','utf8')],['paid_template','','',fs.readFileSync(path+'templates/paid_template.json','utf8')]]};
 const calls=[]; let clock=0; const cache={};
 const sh=n=>({getDataRange:()=>({getValues:()=>sheets[n]}),appendRow:r=>sheets[n].push(r),getLastRow:()=>sheets[n].length,getMaxRows:()=>1000,insertRowsAfter(){},
  getRange:(r,c,h=1,w=1)=>({setValue:v=>{sheets[n][r-1][c-1]=v},setValues:v=>v.forEach((row,i)=>{sheets[n][r-1+i]=sheets[n][r-1+i]||[];row.forEach((x,j)=>sheets[n][r-1+i][c-1+j]=x)})})});
 const ctx={console,Logger:{log(m){calls.push(['LOG',m])}},SHEET_ID:'x',SpreadsheetApp:{openById:()=>({getSheetByName:sh}),flush(){}},
  LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},CacheService:{getScriptCache:()=>({get:k=>cache[k],put:(k,v)=>cache[k]=v})},
  Utilities:{sleep(){},formatDate:(d,z,f)=>f.startsWith('yyyy')?new Date(d).toISOString().slice(0,10):'12/22 21:00'},
  HtmlService:{createHtmlOutput:s=>({s})},ContentService:{MimeType:{JSON:1},createTextOutput:s=>({s,setMimeType(){return this}})},
  UrlFetchApp:{fetch:(u,q)=>{const p=JSON.parse(q.payload);calls.push([u.split('/').slice(-1)[0],p,u]);
   const r=/completions/.test(u)?(o.ai||good)(p,calls):(o.line?o.line(u,p):[200,{}]);return{getResponseCode:()=>r[0],getContentText:()=>JSON.stringify(r[1])}}}};
 vm.createContext(ctx);vm.runInContext(fs.readFileSync(path+'Bot.gs','utf8'),ctx);
 return {sheets,calls,ctx,say:(text,src={type:'user',userId:'U1'},id=Math.random()+'')=>{calls.length=0;ctx.doPost({postData:{contents:JSON.stringify({events:[{type:'message',webhookEventId:id,replyToken:'r',source:src,message:{type:'text',text}}]})}});return calls.filter(c=>['reply','push'].includes(c[0]))}};
}
const ZH='🔮 卦象解析：鼎卦逆位，器重而足弱，提醒你先穩住根基再談擴張，切莫急功近利。\n🧭 方向指引\n先盤點手上資源，再決定下一步要往哪裡走。';
const good=p=>[200,{model:p.model,choices:[{message:{content:ZH},finish_reason:'stop'}]}];
let n=0,bad=0;const ok=(c,m)=>{n++;if(!c){bad++;console.log('FAIL',m)}};
let b=mk(),r=b.say('/抽卡 他說"好"\n然後 =1');
ok(r.length==1&&r[0][0]=='reply'&&r[0][1].messages[0].type=='flex','flex reply w/ quotes');ok(b.sheets.UserPoints[1][2]==1,'free charged');
ok(JSON.stringify(r).includes('第 ')&&!/\((number|question|P\/N)\)/.test(JSON.stringify(r)),'placeholders');ok(b.calls.some(c=>c[0]=='start'&&c[1].chatId=='U1'),'loading');
r=b.say('/進階 最近運勢如何');ok(b.sheets.UserPoints[1][1]==4,'paid charged');
b=mk({ai:p=>p.model=='m1:free'?[429,{error:{message:'busy'}}]:good(p)});b.say('/抽卡 a');ok(b.sheets.UserPoints[1][2]==1,'fallback model');
b=mk({ai:()=>[429,{error:{message:'busy'}}]});r=b.say('/進階 a');ok(b.sheets.UserPoints[1][1]==5,'no charge on fail');ok(JSON.stringify(r).includes('不扣點數'),'fail text');ok(b.calls.filter(c=>c[0]=='completions').length==4,'2 rounds');
const leak={choices:[{message:{content:'7 豐: 天\n8 大畜: 地?\nNo.\nActually "鼎" is hexagram 5? Let\'s search memory internally: The 八卦: 乾、兌、坎、坷、巽、坤、豐、大畜? No, 大畜 is 8th. Could use "初九：趾陷" but if wrong?'}}]};
b=mk({ai:p=>p.model=='m1:free'?[200,leak]:good(p)});r=b.say('/進階 a');ok(!JSON.stringify(r).includes('Actually'),'leak blocked');
b=mk({ai:()=>[200,{choices:[{message:{content:null,reasoning:'blah'}}]}]});b.say('/進階 a');ok(b.sheets.UserPoints[1][1]==5,'reasoning only → fail');
b=mk({ai:()=>[401,{error:{message:'bad key'}}]});b.say('/抽卡 a');ok(b.calls.filter(c=>c[0]=='completions').length==1,'401 stops');
b=mk({line:(u,p)=>p.messages&&p.messages[0].type=='flex'?[400,{message:'invalid'}]:[200,{}]});r=b.say('/抽卡 a');ok(r.at(-1)[1].messages[0].type=='text','plain fallback');
b=mk({line:u=>/reply|push/.test(u)?[400,{}]:[200,{}]});b.say('/進階 a');ok(b.sheets.UserPoints[1][1]==5,'undelivered no charge');
b=mk({line:u=>/reply/.test(u)?[400,{message:'Invalid reply token'}]:[200,{}]});r=b.say('/抽卡 a');ok(r.at(-1)[0]=='push','push when token expired');
const G={type:'group',groupId:'G1',userId:'U1'};b=mk();ok(b.say('大家好',G).length==0,'group silent');ok(b.say('抽卡 a',G).length==0,'group needs slash');ok(b.say('/抽卡 a',G).length==1,'group draw');ok(b.say('/選擇 甘道夫',G).length==1&&b.sheets.UserPreferences[1][1]=='agent2','group choose');
b=mk();b.say('/抽卡 諸葛孔明適合我嗎');ok(b.sheets.Logs.some(x=>x[3]=='抽卡-免費'),'agent name in question');b.say('選擇 諸葛孔明 (Zhuge Liang) - 臥龍先生');ok(b.sheets.Logs.at(-1)[5]=='召喚確認','old button text');
b.say('抽卡 今天如何');ok(b.sheets.Logs.at(-1)[3]=='抽卡-免費','no slash');r=b.say('/紀錄');ok(r[0][1].messages[0].text.includes('今天如何'),'history');
b.say('/抽卡 =IMPORTDATA("http://evil")');ok(b.sheets.Logs.every(x=>x.slice(1).every(v=>!/^[=+]/.test(v))),'formula safe');
r=b.say('我好想死');ok(r[0][1].messages[0].text.includes('1925')&&!JSON.stringify(b.sheets.Logs).includes('想死'),'care');
for(const c of['/召喚','/點數','/說明','你好','我該怎麼辦？','/抽卡','/進階'])ok(b.say(c).length==1,c);
ok(!JSON.stringify(b.say('/點數')).includes('undefined'),'points');b=mk({params:[['PAYMENT_URL','https://pay']]});ok(JSON.stringify(b.say('/點數')).includes('https://pay'),'pay url');
b=mk({used:3,points:0});ok(JSON.stringify(b.say('/抽卡 a')).includes('已用盡'),'quota');b=mk({nopref:1});ok(JSON.stringify(b.say('/抽卡 a')).includes('召喚'),'no agent');
b=mk();b.say('/抽卡 a',undefined,'same');ok(b.say('/抽卡 a',undefined,'same').length==0,'dedupe');
b=mk({params:[['GEMINI_API_KEY','g']]});b.say('/抽卡 a');let g=b.calls.find(c=>c[0]=='completions');ok(/googleapis/.test(g[2])&&!('reasoning'in g[1]),'gemini');
b.ctx.doPost({postData:{contents:'{"events":[]}'}});b.calls.length=0;b.ctx.doPost({postData:{contents:JSON.stringify({events:[{type:'follow',replyToken:'r',source:{userId:'U9'}}]})}});ok(b.calls.some(c=>c[0]=='reply'),'follow');
ok(b.ctx.shortName('Sherlock Holmes (福爾摩斯)')=='福爾摩斯'&&b.ctx.shortName('赫莉奧朵拉 (Heliodora) - 星辰使者')=='赫莉奧朵拉','names');
const GK={params:[['GEMINI_API_KEY','g']]},urls=b=>b.calls.filter(c=>c[0]=='completions').map(c=>c[2]),J=JSON.stringify;
b=mk(GK);r=b.say('/歡樂模式');ok(r[0][1].messages[0].text.includes('已切換到😄 歡樂模式')&&b.sheets.UserPreferences[1][7]=='fun'&&b.sheets.UserPreferences[1][1]=='agent1','fun on, agent kept');
r=b.say('/抽卡 a');ok(urls(b).length==1&&/openrouter/.test(urls(b)[0]),'fun skips gemini');ok(J(r).includes('😄 歡樂模式・m1（免費）'),'footnote on card');ok(b.sheets.UserPoints[1][2]==1,'fun still counts');
ok(b.say('/模式')[0][1].messages[0].text.includes('目前是😄'),'show mode');b.say('/召喚');b.say('/選擇 甘道夫');ok(b.sheets.UserPreferences[1][7]=='fun','mode survives agent change');
b.say('/標準模式');r=b.say('/抽卡 a');ok(/googleapis/.test(urls(b)[0])&&J(r).includes('🔮 標準模式・gemini-3.1-flash-lite'),'standard uses gemini');
b=mk({...GK,ai:p=>/^gemini/.test(p.model)?[429,{error:{message:'x'}}]:good(p)});r=b.say('/抽卡 a');ok(J(r).includes('🔮 標準模式・m1（免費）'),'label shows actual fallback model');
b=mk({nopref:1});b.say('歡樂模式');ok(b.sheets.UserPreferences[1][7]=='fun','new user, no slash');ok(b.say('/模式',{type:'group',groupId:'G',userId:'U1'}).length==1&&b.say('歡樂',{type:'group',groupId:'G',userId:'U1'}).length==0,'group');
ok(mk().say('/標準模式')[0][1].messages[0].text.includes('還沒開通'),'no key is stated');b=mk({ai:()=>[429,{error:{message:'x'}}]});r=b.say('/抽卡 a');ok(J(r).includes('🔮 標準模式')&&!J(r).includes('標準模式・'),'failure has no model');
ok(b.ctx.withQuickReply({}).quickReply.items.every(i=>i.action.label.length<=20),'labels');

b=mk();const V=vm.runInContext('RELEASES',b.ctx),cur=V[0];r=b.say('/版本');const vt=r[0][1].messages[0].text;
ok(r.length==1&&vt.includes('v'+cur.version)&&vt.includes(cur.hexagram+'・'+cur.codename)&&cur.notes.every(x=>vt.includes(x)),'version command');ok(vt.length<5000,'version length');
ok(b.say('版本').length==1&&b.say('/更新紀錄').length==1&&b.say('/Version').length==1,'version aliases');ok(b.say('/版本',G).length==1&&b.say('版本',G).length==0,'version in group');
ok(J(b.say('/抽卡 a')).includes('v'+cur.version+' '+cur.hexagram),'version on card');ok(b.say('/說明')[0][1].messages[0].text.includes('v'+cur.version),'version in help');
ok(JSON.parse(b.ctx.doGet().s).codename==cur.hexagram+'・'+cur.codename,'health codename');
const log=fs.readFileSync(path+'../CHANGELOG.md','utf8');ok(V.every(x=>log.includes(`## v${x.version}「${x.hexagram}・${x.codename}」（${x.date}）`)&&x.notes.every(y=>log.includes('- '+y))),'CHANGELOG in sync');
ok(V.every((x,i)=>!i||x.version<V[i-1].version),'newest first');

const CB={params:[['CHAT_BOT_ID','@abc1234d']]},LB='想多聊聊這張卡';
ok(!J(mk().say('/抽卡 a')).includes(LB),'chat button off by default');ok(!J(mk({params:[['CHAT_BOT_ID','bad id']]}).say('/抽卡 a')).includes(LB),'bad id hidden');
b=mk(CB);r=b.say('/抽卡 我的祕密');let bt=r[0][1].messages[0].contents.footer.contents.at(-1);ok(bt.action.label==LB&&/^\/聊聊 鼎卦 (正|逆)位$/.test(bt.action.text),'chat button free');
ok(J(b.say('/進階 a')).includes(LB),'chat button paid');ok(!J(b.say('/抽卡 a',G)).includes(LB),'no chat button in group');
r=b.say(bt.action.text);const cu=r[0][1].messages[0].contents.footer.contents[0].action.uri;ok(cu.startsWith('https://line.me/R/oaMessage/%40abc1234d/?')&&decodeURIComponent(cu).includes('鼎卦')&&!decodeURIComponent(cu).includes('祕密')&&cu.length<=1000,'chat link');
ok(b.sheets.Logs.some(x=>x[3]=='Reply'&&x[5]=='聊聊'),'chat click logged');ok(!J(b.say('/聊聊',G)).includes('oaMessage'),'chat not in group');ok(J(mk().say('/聊聊')).includes('還沒開放'),'chat closed text');
ok(!J(mk({...CB,ai:()=>[429,{error:{message:'x'}}]}).say('/抽卡 a')).includes(LB),'no chat button on failure');ok(J(b.say('/聊聊 我想死')).includes('1925'),'care before chat');

console.log(n+' tests, '+bad+' failed');
