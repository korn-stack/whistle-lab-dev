
'use strict';
const $=id=>document.getElementById(id),key='whistle-lab-dev';
let records=[],capture=null,ctx=null,stream=null,an=null,source=null,raf=0,active=false,current=null,lo=Infinity,hi=0,previous=0,stable=0,lastPaint=0;
function noteOf(hz,ref=440){const x=69+12*Math.log2(hz/ref),n=Math.round(x);return {name:['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][((n%12)+12)%12]+(Math.floor(n/12)-1),cents:(x-n)*100};}
// STEP 8-4-C-01: software detection thresholds. Values are provisional, not calibrated SPL.
let sensitivity=50,ambientProfile=null,noiseTrial=null;
const NOISE_FRAMES=20;
function clampSensitivity(v){return Math.max(0,Math.min(100,Number.isFinite(Number(v))?Number(v):50));}
function detectionSettings(v=50){
  const s=clampSensitivity(v);
  return {rmsMin:-60-.3*s,peakMin:-65-.3*s,prominence:22-.14*s,localProminence:7-.04*s,ambientMargin:12-.06*s};
}
function finiteDb(v){return Number.isFinite(v)?Math.max(-160,Math.min(0,v)):-160;}
function median(values){
  if(!values.length)return -160;
  const a=values.slice().sort((x,y)=>x-y),i=Math.floor(a.length/2);
  return a.length%2?a[i]:(a[i-1]+a[i])/2;
}
// Select a narrow, prominent local maximum. An ambient spectrum provides an additional
// per-bin rejection gate; continuity breaks close ties, not strong pitch changes.
// This remains a spectral-peak detector, not a fundamental-frequency or whistle classifier.
function peakOf(data,rate,n,min,max,options={}){
  const cfg=detectionSettings(options.sensitivity??50);
  if(!data||data.length<3||!Number.isFinite(rate)||rate<=0||!Number.isFinite(n)||n<=0||!Number.isFinite(min)||!Number.isFinite(max)||min<=0||max<min)return null;
  if(Number.isFinite(options.rms)&&options.rms<=cfg.rmsMin)return null;
  const step=rate/n,a=Math.max(1,Math.ceil(min/step)),b=Math.min(data.length-2,Math.floor(max/step));
  if(a>b)return null;
  const sample=[];
  for(let i=a;i<=b;i+=4)sample.push(finiteDb(data[i]));
  const floor=median(sample);
  const profile=options.ambient&&options.ambient.rate===rate&&options.ambient.n===n&&options.ambient.bins?.length===data.length?options.ambient:null;
  const candidates=[];
  for(let i=a;i<=b;i++){
    const p=data[i],l=finiteDb(data[i-1]),r=finiteDb(data[i+1]);
    if(!Number.isFinite(p)||p<cfg.peakMin||p-floor<cfg.prominence||p<l||p<r||(p===l&&p===r))continue;
    // Reject broad/flat plateaus while retaining a possible two-bin shared maximum.
    if((p===l&&finiteDb(data[i-2])===p)||(p===r&&finiteDb(data[i+2])===p))continue;
    const local=[];
    for(let j=3;j<=6;j++){
      if(i-j>=0)local.push(finiteDb(data[i-j]));
      if(i+j<data.length)local.push(finiteDb(data[i+j]));
    }
    const localProminence=p-median(local);
    if(localProminence<cfg.localProminence)continue;
    let ambientExcess=null;
    if(profile){
      const ambientBin=Math.max(profile.bins[i-1],profile.bins[i],profile.bins[i+1]);
      ambientExcess=p-ambientBin;
      if(ambientExcess<cfg.ambientMargin)continue;
    }
    const denom=l-2*p+r;
    const shift=Number.isFinite(denom)&&denom!==0?Math.max(-.5,Math.min(.5,.5*(l-r)/denom)):0;
    const hz=(i+shift)*step;
    if(hz<min||hz>max)continue;
    candidates.push({hz,peakDb:p,prominence:p-floor,localProminence,ambientExcess});
  }
  if(!candidates.length)return null;
  candidates.sort((x,y)=>y.peakDb-x.peakDb);
  const strongest=candidates[0],previousHz=options.previousHz;
  if(Number.isFinite(previousHz)&&previousHz>0){
    // Do not latch to a subordinate tone after a clear pitch change.
    const close=candidates.filter(c=>strongest.peakDb-c.peakDb<=4&&Math.abs(1200*Math.log2(c.hz/previousHz))<=35);
    if(close.length)return close[0];
  }
  return strongest;
}
function detectionConfidence(p,stableFrames,s=50){
  if(!p)return {key:'none',title:'未検出',detail:'検出条件を満たすピークがありません。'};
  const cfg=detectionSettings(s);
  if(p.ambientExcess!==null&&stableFrames>=3&&p.prominence>=Math.max(25,cfg.prominence+6)&&p.localProminence>=Math.max(10,cfg.localProminence+3)&&p.ambientExcess>=Math.max(12,cfg.ambientMargin+3)){
    return {key:'high',title:'高',detail:'明瞭なピークが継続し、測定した環境雑音との差があります。'};
  }
  if(stableFrames>=2&&p.prominence>=cfg.prominence+3&&p.localProminence>=cfg.localProminence+1){
    return {key:'medium',title:'中',detail:p.ambientExcess===null?'ピークが継続しています（環境雑音未測定）。':'ピークが継続しています。'};
  }
  return {key:'low',title:'低',detail:'ピークが弱い、またはまだ継続性を確認できません。'};
}
function showQuality(q){
  $('confidence').textContent=q.title;
  $('confidence').dataset.quality=q.key;
  $('confidenceDetail').textContent=q.detail+' 音程精度の保証ではありません。';
}
function clearDetection(){
  current=null;stable=0;previous=0;
  $('capture').disabled=true;
  $('note').textContent='—';$('freq').textContent='— Hz';$('cent').textContent='— cent';
  showQuality(detectionConfidence(null,0,sensitivity));
}
function resetNoiseUi(){
  noiseTrial=null;ambientProfile=null;
  $('noiseLevel').textContent='—';
  $('noiseProgress').value=0;$('noiseProgress').hidden=true;
  $('noiseStart').textContent='環境雑音を測定';$('noiseStart').disabled=!active;$('noiseReset').disabled=true;
  $('noiseStatus').textContent=active?'口笛を止めて環境雑音を測定できます。':'マイク開始後に測定できます。';
}
function makeNoiseTrial(rate,n){
  return {rate,n,frames:[],rms:[]};
}
function finishNoiseTrial(trial){
  if(trial.frames.length!==NOISE_FRAMES||trial.rms.length!==NOISE_FRAMES)return null;
  const sorted=trial.rms.slice().sort((a,b)=>a-b);
  const spread=sorted[Math.floor(.9*(sorted.length-1))]-sorted[Math.floor(.1*(sorted.length-1))];
  if(spread>18)return null;
  const bins=new Float32Array(trial.frames[0].length);
  // Median over 20 short spectra rejects transient outliers without retaining user audio.
  const values=new Float32Array(NOISE_FRAMES);
  for(let i=0;i<bins.length;i++){
    for(let j=0;j<NOISE_FRAMES;j++)values[j]=finiteDb(trial.frames[j][i]);
    values.sort();
    bins[i]=(values[9]+values[10])/2;
  }
  return {rate:trial.rate,n:trial.n,bins,rms:median(trial.rms)};
}
function cancelNoise(message){
  noiseTrial=null;
  $('noiseProgress').hidden=true;$('noiseProgress').value=0;
  $('noiseStart').textContent='環境雑音を測定';$('noiseStart').disabled=!active;$('noiseReset').disabled=!active||!ambientProfile;
  $('noiseStatus').textContent=message;
}
function toggleNoise(){
  if(!active||!ctx||!an)return;
  if(noiseTrial){cancelNoise(ambientProfile?'環境雑音の再測定を中止しました。前回の測定値を使用します。':'環境雑音測定を中止しました。');return;}
  noiseTrial=makeNoiseTrial(ctx.sampleRate,an.fftSize);
  clearDetection();
  $('noiseProgress').value=0;$('noiseProgress').hidden=false;
  $('noiseStart').textContent='雑音測定を中止';$('noiseReset').disabled=true;
  $('noiseStatus').textContent='口笛を吹かずにお待ちください（約2秒）。';
}
function collectNoise(data,rms){
  if(!noiseTrial)return;
  noiseTrial.frames.push(new Float32Array(data));noiseTrial.rms.push(rms);
  $('noiseProgress').value=noiseTrial.frames.length;
  if(noiseTrial.frames.length<NOISE_FRAMES)return;
  const result=finishNoiseTrial(noiseTrial);
  if(result){
    ambientProfile=result;$('noiseLevel').textContent=result.rms.toFixed(1);
    cancelNoise('環境雑音を測定しました。現在の検出条件に反映します。');
  }else{
    cancelNoise(ambientProfile?'環境音の変動が大きいため、前回の測定値を維持しました。':'環境音の変動が大きいため、再測定してください。');
  }
}
function showStatus(s){$('status').textContent=s;}
let lastSpectrum=null;
function draw(data,rate,n){lastSpectrum={data,rate,n};const canvas=$('spectrum'),ratio=Math.min(devicePixelRatio||1,2),w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;if($('spectrumStatus').textContent!=='直近のスペクトル（相対レベル）')$('spectrumStatus').textContent='直近のスペクトル（相対レベル）';if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);}const c=canvas.getContext('2d');c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,h);const top=12,bottom=h-24,left=33,right=w-8,maxHz=Math.min(12000,rate/2);const palette=getComputedStyle(canvas);c.font='10px sans-serif';c.fillStyle=palette.getPropertyValue('--muted').trim()||'#91A8BE';c.strokeStyle=palette.getPropertyValue('--line').trim()||'#2C455E';for(const db of [-100,-75,-50,-25,0]){let y=bottom-(db+100)/100*(bottom-top);c.beginPath();c.moveTo(left,y);c.lineTo(right,y);c.stroke();c.fillText(db,left-30,y+3);}for(let f=0;f<=maxHz;f+=3000){let x=left+f/maxHz*(right-left);c.fillText(f===0?'0':f/1000+'k',Math.min(x,right-17),h-7);}c.beginPath();c.strokeStyle=palette.getPropertyValue('--accent').trim()||'#61D9FA';c.lineWidth=1.2;for(let x=Math.ceil(left);x<=right;x++){const a=Math.floor((x-left)/(right-left)*maxHz*n/rate),b=Math.min(data.length-1,Math.ceil((x+1-left)/(right-left)*maxHz*n/rate));let db=-100;for(let i=a;i<=b;i++)db=Math.max(db,data[i]??-100);let y=bottom-Math.min(100,Math.max(0,db+100))/100*(bottom-top);if(x===Math.ceil(left))c.moveTo(x,y);else c.lineTo(x,y);}c.stroke();}
async function start(){
  if(active)return;
  $('start').disabled=true;
  try{
    if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw Error('マイク利用にはHTTPSのWebページが必要です。');
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!AC)throw Error('Web Audio非対応です。');
    ctx=new AC();await ctx.resume();
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1},video:false});
    await ctx.resume();
    an=ctx.createAnalyser();an.fftSize=8192;an.smoothingTimeConstant=.12;
    source=ctx.createMediaStreamSource(stream);source.connect(an);
    const bins=new Float32Array(an.frequencyBinCount),wave=new Float32Array(an.fftSize);
    lo=Infinity;hi=0;lastPaint=0;clearDetection();
    $('min').textContent=$('max').textContent='—';
    active=true;$('stop').disabled=false;$('state').textContent='測定中';
    resetNoiseUi();
    const actual=stream.getAudioTracks()[0].getSettings?.()||{};
    $('config').textContent=`サンプルレート ${ctx.sampleRate} Hz / FFT ${an.fftSize} / AGC: ${actual.autoGainControl??'不明'} / 雑音抑制: ${actual.noiseSuppression??'不明'} / エコー除去: ${actual.echoCancellation??'不明'}`;
    showStatus('音を入力してください。');
    function tick(t){
      if(!active)return;
      raf=requestAnimationFrame(tick);
      if(t-lastPaint<100)return;
      lastPaint=t;
      an.getFloatFrequencyData(bins);an.getFloatTimeDomainData(wave);
      let sum=0;for(const x of wave)sum+=x*x;
      const rms=20*Math.log10(Math.max(1e-9,Math.sqrt(sum/wave.length)));
      const [min,max]=$('range').value.split(',').map(Number);
      $('level').textContent=rms.toFixed(1);
      $('limit').textContent=Math.floor(Math.min(max,ctx.sampleRate/2-ctx.sampleRate/an.fftSize));
      draw(bins,ctx.sampleRate,an.fftSize);
      if(noiseTrial){clearDetection();collectNoise(bins,rms);return;}
      const p=peakOf(bins,ctx.sampleRate,an.fftSize,min,max,{sensitivity,rms,ambient:ambientProfile,previousHz:previous});
      if(!p){clearDetection();return;}
      const ref=Number($('ref').value),note=noteOf(p.hz,ref);
      // Preserve existing capture keys and v1 JSON layout; confidence/calibration is session-only.
      current={hz:p.hz,peakDb:p.peakDb,...note,rmsDbfs:rms,referenceHz:ref,sampleRate:ctx.sampleRate,fftSize:an.fftSize,settings:actual,range:[min,max],measuredAt:new Date().toISOString(),method:'filtered spectral peak v2'};
      $('note').textContent=note.name;
      $('freq').textContent=p.hz.toFixed(1)+' Hz';
      $('cent').textContent=(note.cents>=0?'+':'')+note.cents.toFixed(1)+' cent';
      $('capture').disabled=false;
      stable=previous&&Math.abs(1200*Math.log2(p.hz/previous))<35?stable+1:1;
      previous=p.hz;
      showQuality(detectionConfidence(p,stable,sensitivity));
      if(stable>=3){
        lo=Math.min(lo,p.hz);hi=Math.max(hi,p.hz);
        $('min').textContent=noteOf(lo,ref).name+' / '+lo.toFixed(0)+'Hz';
        $('max').textContent=noteOf(hi,ref).name+' / '+hi.toFixed(0)+'Hz';
      }
    }
    raf=requestAnimationFrame(tick);
  }catch(e){await stop();showStatus('開始できません：'+e.message);}
}
async function stop(){
  active=false;cancelAnimationFrame(raf);
  stream?.getTracks().forEach(t=>t.stop());
  try{source?.disconnect();await ctx?.close();}catch{}
  stream=ctx=an=source=null;
  clearDetection();
  $('start').disabled=false;$('stop').disabled=true;$('state').textContent='停止中';
  $('level').textContent='—';
  cancelNoise(ambientProfile?'前回の測定値（次回マイク開始時に解除）':'マイク開始後に測定できます。');
  ambientProfile=null;
  showStatus('停止しました。');
}
function render(){const out=$('entries');out.replaceChildren();$('count').textContent=records.length+'件';if(!records.length){out.textContent='まだ研究記録はありません。';return;}for(const r of [...records].reverse()){const el=document.createElement('article');el.className='entry';const title=document.createElement('strong');title.textContent=r.title;const meta=document.createElement('div');meta.className='muted';meta.textContent=new Date(r.date).toLocaleString('ja-JP')+' / '+(r.hz?`${r.hz.toFixed(1)} Hz・${noteOf(r.hz,r.referenceHz||440).name}`:'周波数未記録');const text=document.createElement('p');text.textContent=[`下顎：${r.jaw} ／ 舌：${r.tongue}`,r.distance?`距離：${r.distance} cm`:'',r.capture?`測定時入力：${r.capture.rmsDbfs.toFixed(1)} dBFS（未校正）`:'',r.memo].filter(Boolean).join('\n');el.append(title,meta,text);out.append(el);}}
function persist(next){try{localStorage.setItem(key,JSON.stringify(next));records=next;render();return true;}catch(e){$('saveStatus').textContent='保存失敗：空き容量やブラウザ設定を確認してください。';return false;}}
try{const v=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(v))records=v;}catch{$('saveStatus').textContent='既存記録を読み込めませんでした。';}render();
$('start').onclick=start;$('stop').onclick=stop;$('capture').onclick=()=>{if(!current)return;capture={...current};$('manual').value=capture.hz.toFixed(1);$('captured').textContent=`測定値添付：${capture.name} / ${capture.hz.toFixed(1)} Hz`;};$('clearCapture').onclick=()=>{capture=null;$('captured').textContent='マイク測定値の添付なし';};$('manual').addEventListener('input',()=>{if(capture){capture=null;$('captured').textContent='手動編集のため測定値の添付を解除しました。';}});
$('form').onsubmit=e=>{e.preventDefault();const r={id:crypto.randomUUID?.()||Date.now()+'-'+Math.random(),date:new Date().toISOString(),title:$('title').value.trim(),hz:capture?.hz||Number($('manual').value)||null,referenceHz:capture?.referenceHz||Number($('ref').value),distance:Number($('distance').value)||null,jaw:$('jaw').value,tongue:$('tongue').value,memo:$('memo').value,capture};if(!r.title)return;if(persist([...records,r])){$('saveStatus').textContent='保存しました。';$('title').value='';$('manual').value='';$('memo').value='';$('clearCapture').click();}};
$('export').onclick=()=>{const blob=new Blob([JSON.stringify({app:'Whistle Lab DEV',version:1,records},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='whistle-lab-dev-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);};$('importButton').onclick=()=>$('importFile').click();$('importFile').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;const data=JSON.parse(await file.text());if(data.app!=='Whistle Lab DEV'||data.version!==1||!Array.isArray(data.records)||!data.records.every(r=>r&&typeof r.id==='string'&&typeof r.title==='string'&&typeof r.date==='string'&&(r.hz===null||Number.isFinite(r.hz)&&r.hz>0)&&(!r.capture||Number.isFinite(r.capture.rmsDbfs))))throw Error('形式が違います。');const seen=new Set(records.map(r=>r.id)),next=[...records];for(const r of data.records){if(!seen.has(r.id)){next.push(r);seen.add(r.id);}}if(persist(next))$('saveStatus').textContent='復元しました。既存の記録は保持されています。';}catch(e){$('saveStatus').textContent='復元失敗：'+e.message;}finally{$('importFile').value='';}};
window.addEventListener('pagehide',()=>{stream?.getTracks().forEach(t=>t.stop());});

// Sensitivity and ambient calibration are session settings, not research storage.
$('sensitivity').addEventListener('input',()=>{
  sensitivity=clampSensitivity($('sensitivity').value);
  $('sensitivityValue').textContent=sensitivity+'%';
  stable=0;previous=0;
  if(!noiseTrial)clearDetection();
});
$('noiseStart').addEventListener('click',toggleNoise);
$('noiseReset').addEventListener('click',()=>{if(!active||noiseTrial)return;resetNoiseUi();clearDetection();$('noiseStatus').textContent='雑音補正を解除しました。必要に応じて再測定してください。';});
resetNoiseUi();
showQuality(detectionConfidence(null,0,sensitivity));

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
