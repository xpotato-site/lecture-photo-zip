import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile, utimes, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from './fixture.mjs';
import { readStoredZip } from './verify-zip.mjs';

const base=new URL('../dist/lecture-photo-filenames/',import.meta.url);
const allowed=new Set(['index.html','style.css','main.mjs','names.mjs','zip.mjs']);
const content={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8'};
const server=createServer(async (req,res)=>{
  const suffix=req.url==='/lecture-photo-filenames/'?'index.html':req.url.match(/^\/lecture-photo-filenames\/([^/]+)$/)?.[1];
  if(!allowed.has(suffix)){res.writeHead(404).end();return;}
  res.writeHead(200,{'Content-Type':content[suffix.split('.').at(-1)]}).end(await readFile(new URL(suffix,base)));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const bin=process.env.RENAMER_BROWSER_BIN||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';await access(bin);
const profile=await mkdtemp(join(tmpdir(),'lecture-renamer-test-'));
const browser=spawn(bin,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-background-networking',
  '--disable-component-update','--disable-sync','--no-proxy-server','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
let socket;
try {
  let port;
  for(let i=0;i<120&&!port;i++){
    if(browser.exitCode!==null)throw Error('Chromium exited');
    try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\s/)[0]);}catch{}
    if(!port)await wait(100);
  }
  assert.ok(port);
  const [page]=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(page.webSocketDebuggerUrl);await once(socket,'open');
  let seq=0;const pending=new Map(), exceptions=[], requests=[];
  socket.addEventListener('message',e=>{
    const m=JSON.parse(e.data);
    if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.text);
    if(m.method==='Network.requestWillBeSent')requests.push(m.params.request.url);
    if(pending.has(m.id)){
      const waiter=pending.get(m.id);pending.delete(m.id);clearTimeout(waiter.timer);
      m.error?waiter.reject(Error(JSON.stringify(m.error))):waiter.resolve(m.result);
    }
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},6000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });
  const evalJS=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  };
  const query=sel=>'document.querySelector('+JSON.stringify(sel)+')';
  const click=sel=>evalJS(query(sel)+'.click()');
  const text=sel=>evalJS(query(sel)+'.textContent');
  const value=sel=>evalJS(query(sel)+'.value');
  const bool=sel=>evalJS('Boolean('+query(sel)+')');
  const disabled=sel=>evalJS(query(sel)+'.disabled');
  const set=(sel,value)=>evalJS('(()=>{const a='+query(sel)+';a.value='+JSON.stringify(value)+';a.dispatchEvent(new Event("input",{bubbles:true}));a.dispatchEvent(new Event("change",{bubbles:true}));})()');
  async function barrier(predicate,label){
    for(let i=0;i<100;i++){if(await evalJS(predicate))return;await wait(35);}
    throw Error(label+' timed out. '+(await bool('#status')?await text('#status'):''));
  }
  async function locateFiles(files){
    const {root}=await send('DOM.getDocument');
    const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:'#photos'});
    await send('DOM.setFileInputFiles',{nodeId,files});
  }
  async function load(width,mobile=false,dark=false){
    await send('Emulation.setDeviceMetricsOverride',{width,height:830,deviceScaleFactor:1,mobile});
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:dark?'dark':'light'}]});
    await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/lecture-photo-filenames/'});
    await barrier('Boolean(document.querySelector("#photos")) && document.readyState==="complete"','page ready');
  }
  const common='長い講義の写真'.repeat(9)+'。PNG.png';
  const a=join(profile,'a'),b=join(profile,'b'),dl=join(profile,'saved');await mkdir(a);await mkdir(b);await mkdir(dl);
  const p1=join(a,common),p2=join(b,common);
  const content1=fixture(170,90),content2=fixture(90,170);
  await writeFile(p1,content1);await writeFile(p2,content2);
  await utimes(p1,new Date(2026,11,2,9,7,6),new Date(2026,11,2,9,7,6));
  await utimes(p2,new Date(2026,11,2,9,8,13),new Date(2026,11,2,9,8,13));
  await send('Runtime.enable');await send('Page.enable');await send('Network.enable');
  await send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:dl});

  async function choose(width, mobile=false,dark=false){
    await load(width,mobile,dark);
    await locateFiles([p1,p2]);
    await set('#date-source','manual');
    await set('#lecture-date','2026-12-02T08:30:00');
    await set('#start','7');
    await set('#subject','流体工学');
    await barrier('document.querySelector("#file-list").textContent.includes("20261202-083000")','manual date preview');
    const data=await text('#file-list');
    assert.match(data,/20261202-083000_流体工学_007\.png/);
    assert.match(data,/20261202-083000_流体工学_008\.png/);
    assert.equal(await disabled('#download'),false);
    assert.ok(await evalJS('document.documentElement.scrollWidth<=innerWidth'),'photo names and controls stay within the page');
  }
  for(const [width,mobile,dark] of [[320,true,false],[390,true,true],[1120,false,false]]){
    await choose(width,mobile,dark);
    const before=await text('#file-list');
    await evalJS(query('#photos')+'.dispatchEvent(new Event("cancel",{bubbles:true}))');
    assert.equal(await text('#file-list'),before,'no change on synthetic chooser cancel');
    await set('#subject','超長い科目の名前'.repeat(25)+"/?末尾");
    const long=await text('#file-list');
    assert.ok(long.includes('20261202-083000_超長い科目の名前'));
    assert.ok(await evalJS('document.documentElement.scrollWidth<=innerWidth'),'long Japanese + long originals must not cause horizontal scroll');
    await set('#subject','流体工学');
    await set('#date-source','modified');
    const changed=await text('#file-list');
    assert.match(changed,/20261202-090706_流体工学_007\.png/);
    assert.match(changed,/20261202-090813_流体工学_008\.png/);
    assert.doesNotMatch(changed,/20261202-083000_流体工学_00[78]\.png/);

    await click('button[data-action="up"][data-index="1"]');
    const reordered=await text('#file-list');
    assert.match(reordered,/20261202-090813_流体工学_007\.png/);
    assert.match(reordered,/20261202-090706_流体工学_008\.png/);

    if(width===320&&process.env.RENAMER_SHOT){
      await evalJS('window.scrollTo(0,0)');
      const result=await send('Page.captureScreenshot',{format:'png'});
      await writeFile(process.env.RENAMER_SHOT,Buffer.from(result.data,'base64'));
    }
    console.log('Chromium '+width+'px: manual/file modified distinction, duplicate originals, long Japanese, chooser cancellation and layout');
  }
  await choose(390,true,false);
  await click('#download');
  let savedName, data;
  for(let i=0;i<110&&!data;i++){
    savedName=(await readdir(dl)).find(x=>x.endsWith('.zip'));
    if(savedName){try{data=await readFile(join(dl,savedName));}catch{}}
    if(!data)await wait(70);
  }
  assert.ok(data,'a real ZIP must be downloaded');
  if(process.env.RENAMER_ZIP)await writeFile(process.env.RENAMER_ZIP,data);
  const entries=readStoredZip(data);
  assert.equal(entries.length,2);
  assert.deepEqual(entries.map(row=>row.name),['20261202-083000_流体工学_007.png','20261202-083000_流体工学_008.png']);
  assert.deepEqual(entries[0].bytes,content1);
  assert.deepEqual(entries[1].bytes,content2);
  assert.deepEqual(await readFile(p1),content1);
  assert.deepEqual(await readFile(p2),content2);
  console.log('Real downloaded ZIP: original bytes and Unicode filenames preserved; original disk files unchanged');

  // Simulated very slow read, independent of which standard File API the production builder chooses.
  await choose(320,true,false);
  await evalJS('(()=>{const read=Blob.prototype.arrayBuffer,str=Blob.prototype.stream;function gate(){return new Promise(resolve=>{window.releaseSynthetic=resolve;});} Blob.prototype.arrayBuffer=function(){return gate().then(()=>read.call(this));}; Blob.prototype.stream=function(){const input=str.call(this).getReader();let first=true;return new ReadableStream({async pull(c){if(first){first=false;await gate();} const item=await input.read();if(item.done)c.close();else c.enqueue(item.value);},cancel(){return input.cancel();}});};})()');
  await click('#download');
  await barrier('typeof window.releaseSynthetic==="function"&&!document.querySelector("#cancel").disabled','generation can be cancelled during a read');
  await click('#cancel');
  await evalJS('window.releaseSynthetic()');
  await barrier('!document.querySelector("#download").disabled','cancel returns to editable state');
  await wait(300);
  assert.deepEqual((await readdir(dl)).filter(x=>x.endsWith('.zip')),[savedName],'cancelled generation must not emit a second archive');
  console.log('Generation cancellation: held File read and verified no partial/second download');
  assert.deepEqual(exceptions,[]);
  assert.deepEqual(requests.filter(u=>!u.startsWith('http://127.0.0.1:')&&!u.startsWith('blob:http://127.0.0.1:')&&!u.startsWith('data:')),[],'no external requests');
  assert.equal(await evalJS('localStorage.length+sessionStorage.length'),0,'no persistent filenames');
} finally {
  socket?.close();
  if(browser.exitCode===null){browser.kill();await Promise.race([once(browser,'exit'),wait(3000)]);}
  server.close();
  await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150}).catch(()=>{});
}
