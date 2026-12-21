
'use strict';
const $=id=>document.getElementById(id),key='whistle-lab-dev';
let records=[],capture=null,ctx=null,stream=null,an=null,source=null,raf=0,active=false,current=null,lo=Infinity,hi=0,previous=0,stable=0,lastPaint=0;
function noteOf(hz,ref=440){const x=69+12*Math.log2(hz/ref),n=Math.round(x);return {name:['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][((n%12)+12)%12]+(Math.floor(n/12)-1),cents:(x-n)*100};}
function peakOf(data,rate,n,min,max){const step=rate/n,a=Math.max(1,Math.ceil(min/step)),b=Math.min(data.length-2,Math.floor(max/step));let idx=-1,p=-Infinity;for(let i=a;i<=b;i++)if(data[i]>p){p=data[i];idx=i;}if(idx<0||p< -80)return null;const around=[];for(let i=a;i<=b;i+=4)if(Number.isFinite(data[i]))around.push(data[i]);around.sort((a,b)=>a-b);const floor=around[Math.floor(around.length/2)]??-120;if(p-floor<15)return null;const l=data[idx-1],r=data[idx+1],d=l-2*p+r;const shift=Number.isFinite(d)&&d!==0?Math.max(-.5,Math.min(.5,.5*(l-r)/d)):0;return {hz:(idx+shift)*step,peakDb:p};}
function showStatus(s){$('status').textContent=s;}
let lastSpectrum=null;
function draw(data,rate,n){lastSpectrum={data,rate,n};const canvas=$('spectrum'),ratio=Math.min(devicePixelRatio||1,2),w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;if($('spectrumStatus').textContent!=='直近のスペクトル（相対レベル）')$('spectrumStatus').textContent='直近のスペクトル（相対レベル）';if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);}const c=canvas.getContext('2d');c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,h);const top=12,bottom=h-24,left=33,right=w-8,maxHz=Math.min(12000,rate/2);const palette=getComputedStyle(canvas);c.font='10px sans-serif';c.fillStyle=palette.getPropertyValue('--muted').trim()||'#91A8BE';c.strokeStyle=palette.getPropertyValue('--line').trim()||'#2C455E';for(const db of [-100,-75,-50,-25,0]){let y=bottom-(db+100)/100*(bottom-top);c.beginPath();c.moveTo(left,y);c.lineTo(right,y);c.stroke();c.fillText(db,left-30,y+3);}for(let f=0;f<=maxHz;f+=3000){let x=left+f/maxHz*(right-left);c.fillText(f===0?'0':f/1000+'k',Math.min(x,right-17),h-7);}c.beginPath();c.strokeStyle=palette.getPropertyValue('--accent').trim()||'#61D9FA';c.lineWidth=1.2;for(let x=Math.ceil(left);x<=right;x++){const a=Math.floor((x-left)/(right-left)*maxHz*n/rate),b=Math.min(data.length-1,Math.ceil((x+1-left)/(right-left)*maxHz*n/rate));let db=-100;for(let i=a;i<=b;i++)db=Math.max(db,data[i]??-100);let y=bottom-Math.min(100,Math.max(0,db+100))/100*(bottom-top);if(x===Math.ceil(left))c.moveTo(x,y);else c.lineTo(x,y);}c.stroke();}
async function start(){if(active)return;$('start').disabled=true;try{if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw Error('マイク利用にはHTTPSのWebページが必要です。');const AC=window.AudioContext||window.webkitAudioContext;if(!AC)throw Error('Web Audio非対応です。');ctx=new AC();await ctx.resume();stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1},video:false});await ctx.resume();an=ctx.createAnalyser();an.fftSize=8192;an.smoothingTimeConstant=.12;source=ctx.createMediaStreamSource(stream);source.connect(an);const bins=new Float32Array(an.frequencyBinCount),wave=new Float32Array(an.fftSize);lo=Infinity;hi=0;stable=0;previous=0;lastPaint=0;current=null;$('min').textContent=$('max').textContent='—';active=true;$('stop').disabled=false;$('state').textContent='測定中';const actual=stream.getAudioTracks()[0].getSettings?.()||{};$('config').textContent=`サンプルレート ${ctx.sampleRate} Hz / FFT ${an.fftSize} / AGC: ${actual.autoGainControl??'不明'} / 雑音抑制: ${actual.noiseSuppression??'不明'} / エコー除去: ${actual.echoCancellation??'不明'}`;showStatus('音を入力してください。');
function tick(t){if(!active)return;raf=requestAnimationFrame(tick);if(t-lastPaint<100)return;lastPaint=t;an.getFloatFrequencyData(bins);an.getFloatTimeDomainData(wave);let sum=0;for(const x of wave)sum+=x*x;const rms=20*Math.log10(Math.max(1e-9,Math.sqrt(sum/wave.length)));const [min,max]=$('range').value.split(',').map(Number);$('level').textContent=rms.toFixed(1);$('limit').textContent=Math.floor(Math.min(max,ctx.sampleRate/2-ctx.sampleRate/an.fftSize));const p=rms> -75?peakOf(bins,ctx.sampleRate,an.fftSize,min,max):null;draw(bins,ctx.sampleRate,an.fftSize);if(!p){current=null;stable=0;previous=0;$('capture').disabled=true;$('note').textContent='—';$('freq').textContent='— Hz';$('cent').textContent='— cent';return;}const ref=Number($('ref').value),note=noteOf(p.hz,ref);current={...p,...note,rmsDbfs:rms,referenceHz:ref,sampleRate:ctx.sampleRate,fftSize:an.fftSize,settings:actual,range:[min,max],measuredAt:new Date().toISOString(),method:'strongest spectral peak'};$('note').textContent=note.name;$('freq').textContent=p.hz.toFixed(1)+' Hz';$('cent').textContent=(note.cents>=0?'+':'')+note.cents.toFixed(1)+' cent';$('capture').disabled=false;stable=previous&&Math.abs(1200*Math.log2(p.hz/previous))<35?stable+1:1;previous=p.hz;if(stable>=3){lo=Math.min(lo,p.hz);hi=Math.max(hi,p.hz);$('min').textContent=noteOf(lo,ref).name+' / '+lo.toFixed(0)+'Hz';$('max').textContent=noteOf(hi,ref).name+' / '+hi.toFixed(0)+'Hz';}}raf=requestAnimationFrame(tick);
}catch(e){await stop();showStatus('開始できません：'+e.message);}}
async function stop(){active=false;cancelAnimationFrame(raf);stream?.getTracks().forEach(t=>t.stop());try{source?.disconnect();await ctx?.close();}catch{}stream=ctx=an=source=null;current=null;$('capture').disabled=true;$('start').disabled=false;$('stop').disabled=true;$('state').textContent='停止中';$('note').textContent='—';$('freq').textContent='— Hz';$('cent').textContent='— cent';$('level').textContent='—';showStatus('停止しました。');}
function render(){const out=$('entries');out.replaceChildren();$('count').textContent=records.length+'件';if(!records.length){out.textContent='まだ研究記録はありません。';return;}for(const r of [...records].reverse()){const el=document.createElement('article');el.className='entry';const title=document.createElement('strong');title.textContent=r.title;const meta=document.createElement('div');meta.className='muted';meta.textContent=new Date(r.date).toLocaleString('ja-JP')+' / '+(r.hz?`${r.hz.toFixed(1)} Hz・${noteOf(r.hz,r.referenceHz||440).name}`:'周波数未記録');const text=document.createElement('p');text.textContent=[`下顎：${r.jaw} ／ 舌：${r.tongue}`,r.distance?`距離：${r.distance} cm`:'',r.capture?`測定時入力：${r.capture.rmsDbfs.toFixed(1)} dBFS（未校正）`:'',r.memo].filter(Boolean).join('\n');el.append(title,meta,text);out.append(el);}}
function persist(next){try{localStorage.setItem(key,JSON.stringify(next));records=next;render();return true;}catch(e){$('saveStatus').textContent='保存失敗：空き容量やブラウザ設定を確認してください。';return false;}}
try{const v=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(v))records=v;}catch{$('saveStatus').textContent='既存記録を読み込めませんでした。';}render();
$('start').onclick=start;$('stop').onclick=stop;$('capture').onclick=()=>{if(!current)return;capture={...current};$('manual').value=capture.hz.toFixed(1);$('captured').textContent=`測定値添付：${capture.name} / ${capture.hz.toFixed(1)} Hz`;};$('clearCapture').onclick=()=>{capture=null;$('captured').textContent='マイク測定値の添付なし';};$('manual').addEventListener('input',()=>{if(capture){capture=null;$('captured').textContent='手動編集のため測定値の添付を解除しました。';}});
$('form').onsubmit=e=>{e.preventDefault();const r={id:crypto.randomUUID?.()||Date.now()+'-'+Math.random(),date:new Date().toISOString(),title:$('title').value.trim(),hz:capture?.hz||Number($('manual').value)||null,referenceHz:capture?.referenceHz||Number($('ref').value),distance:Number($('distance').value)||null,jaw:$('jaw').value,tongue:$('tongue').value,memo:$('memo').value,capture};if(!r.title)return;if(persist([...records,r])){$('saveStatus').textContent='保存しました。';$('title').value='';$('manual').value='';$('memo').value='';$('clearCapture').click();}};
$('export').onclick=()=>{const blob=new Blob([JSON.stringify({app:'Whistle Lab DEV',version:1,records},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='whistle-lab-dev-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);};$('importButton').onclick=()=>$('importFile').click();$('importFile').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;const data=JSON.parse(await file.text());if(data.app!=='Whistle Lab DEV'||data.version!==1||!Array.isArray(data.records)||!data.records.every(r=>r&&typeof r.id==='string'&&typeof r.title==='string'&&typeof r.date==='string'&&(r.hz===null||Number.isFinite(r.hz)&&r.hz>0)&&(!r.capture||Number.isFinite(r.capture.rmsDbfs))))throw Error('形式が違います。');const seen=new Set(records.map(r=>r.id)),next=[...records];for(const r of data.records){if(!seen.has(r.id)){next.push(r);seen.add(r.id);}}if(persist(next))$('saveStatus').textContent='復元しました。既存の記録は保持されています。';}catch(e){$('saveStatus').textContent='復元失敗：'+e.message;}finally{$('importFile').value='';}};
window.addEventListener('pagehide',()=>{stream?.getTracks().forEach(t=>t.stop());});

// STEP 8-4-B-01: presentation/navigation only.
const viewLabels={measure:'リアルタイム測定',analysis:'音響分析',experiment:'実験室',records:'研究記録',settings:'設定'};
let viewName='measure';
function openView(name){
  if(!Object.prototype.hasOwnProperty.call(viewLabels,name))return;
  viewName=name;
  for(const key of Object.keys(viewLabels))$('view-'+key).hidden=key!==name;
  for(const b of document.querySelectorAll('.bottom-nav [data-view]')){
    if(b.dataset.view===name)b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  }
  $('pageLabel').textContent=viewLabels[name];
  if(name==='analysis'){
    // Cache is a reference to the latest FFT buffer; redraw a hidden canvas on reveal.
    $('spectrumStatus').textContent=lastSpectrum?'直近のスペクトル（相対レベル）':'マイク測定を開始するとスペクトルを表示します。';
    requestAnimationFrame(()=>{if(viewName==='analysis'&&lastSpectrum)draw(lastSpectrum.data,lastSpectrum.rate,lastSpectrum.n);});
  }
  window.scrollTo({top:0,behavior:'auto'});
}
for(const b of document.querySelectorAll('[data-view]'))b.addEventListener('click',()=>openView(b.dataset.view));
// Preserve the original capture handler and only navigate after a real capture.
$('capture').addEventListener('click',()=>{if(capture)openView('experiment');});
// Reflect existing save/restore outcomes without changing the data pipeline.
const syncSaveStatus=()=>{$('recordStatus').textContent=$('saveStatus').textContent;};
const saveObserver=new MutationObserver(syncSaveStatus);
saveObserver.observe($('saveStatus'),{subtree:true,childList:true,characterData:true});
syncSaveStatus();
// The tuning needle only presents the existing cent result; it does not alter detection.
const syncPitchIndicator=()=>{
  const marker=$('pitchIndicator');
  if(!current||!Number.isFinite(current.cents)){marker.hidden=true;return;}
  marker.style.left=Math.max(0,Math.min(100,50+current.cents))+'%';
  marker.hidden=false;
};
const pitchObserver=new MutationObserver(syncPitchIndicator);
pitchObserver.observe($('cent'),{subtree:true,childList:true,characterData:true});
syncPitchIndicator();
openView('measure');
