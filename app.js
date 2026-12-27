
'use strict';
const $=id=>document.getElementById(id),key='whistle-lab-dev';
// E-001: update only changed live presentation text; calculations remain untouched.
const analysisControlIds={start:'analysisStart',stop:'analysisStop',hold:'analysisHold',capture:'analysisCapture'};
const analysisTextIds={state:'analysisState',hold:'analysisHold',status:'analysisStatus'};
function setText(id,value){
  const text=String(value),el=$(id);
  if(el.textContent!==text)el.textContent=text;
  const mirror=analysisTextIds[id]&&$(analysisTextIds[id]);
  if(mirror&&mirror.textContent!==text)mirror.textContent=text;
}
function setControlDisabled(id,disabled){
  const el=$(id),mirror=$(analysisControlIds[id]);
  if(el.disabled!==disabled)el.disabled=disabled;
  if(mirror.disabled!==disabled)mirror.disabled=disabled;
}

let records=[],capture=null,ctx=null,stream=null,an=null,source=null,raf=0,active=false,current=null,lo=Infinity,hi=0,previous=0,stable=0,lastPaint=0;
function noteOf(hz,ref=440){const x=69+12*Math.log2(hz/ref),n=Math.round(x);return {name:['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][((n%12)+12)%12]+(Math.floor(n/12)-1),cents:(x-n)*100};}
// M-2: target and tuner presentation are session-only; the original pitch detector stays unchanged.
const TARGET_MIN_HZ=200,TARGET_MAX_HZ=12000;
let tunerNeedle=null,tunerNeedleKey='',referencePlayback=null;
let metroAudioJob=null,rhythmAudioJob=null;
const metro={phase:'idle',token:0,config:null,origin:0,index:-1,accents:[2,1,1,1,1,1,1,1,1,1,1,1],taps:[]};
let practiceTool='clock';
const rhythm={phase:'idle',token:0,cfg:null,stats:rhythmNewStats(),wave:null,raf:0,origin:null,lastFrame:null,cancel:false};
function targetFrequency(){
  const value=$('targetNote').value;
  if(value==='none'||value==='')return null;
  let hz;
  if(value==='custom')hz=Number($('targetCustomHz').value);
  else{
    const n=Number(value),ref=Number($('ref').value);
    if(!Number.isInteger(n)||n<60||n>120||!Number.isFinite(ref)||ref<=0)return null;
    hz=ref*Math.pow(2,(n-69)/12);
  }
  return Number.isFinite(hz)&&hz>=TARGET_MIN_HZ&&hz<=TARGET_MAX_HZ?hz:null;
}
function targetDifference(hz,target,tolerance){
  if(!Number.isFinite(hz)||hz<=0||!Number.isFinite(target)||target<=0)return null;
  const cents=1200*Math.log2(hz/target);
  return {hz:hz-target,cents,match:Math.abs(cents)<=tolerance+1e-9};
}
function signedFixed(v,n){const rounded=Number(v.toFixed(n));return (rounded>0?'+':'')+rounded.toFixed(n);}
function updateTunerDisplay(reset=false){
  const target=targetFrequency(),selected=$('targetNote').value!=='none'&&$('targetNote').value!=='';
  const tolerance=Number($('targetTolerance').value)||10;
  const difference=current&&target?targetDifference(current.hz,target,tolerance):null;
  const match=difference?.match===true;
  const status=target?(difference?(match?'許容範囲内':difference.cents>0?'目標より高い':'目標より低い'):'未検出'):(selected?'入力値を確認':'目標なし');
  setText('targetFrequency',target?target.toFixed(2)+' Hz':'—');
  setText('targetDeltaHz',difference?signedFixed(difference.hz,1)+' Hz':'—');
  setText('targetDeltaCent',difference?signedFixed(difference.cents,1)+' cent':'—');
  setText('targetMatch',status);
  const state=match?'yes':difference?'no':'none';
  if($('targetMatch').dataset.match!==state)$('targetMatch').dataset.match=state;
  setText('tunerScaleMode',target?'針：目標音との差（±50 cent）':'針：最寄り音との差（±50 cent）');
  for(const id of ['pitchPanel','targetPanel']){
    const panel=$(id);
    if(panel.dataset.match!==state)panel.dataset.match=state;
  }
  setText('pitchTargetSummary',target?'目標 '+target.toFixed(2)+' Hz ｜ ±'+tolerance+' cent':selected?'有効な目標周波数を入力してください':'目標なし');
  setText('pitchTargetStatus',status);
  const band=$('toleranceBand');
  if(band.hidden===Boolean(target))band.hidden=!target;
  if(target){
    const half=Math.max(0,Math.min(50,tolerance));
    const start=(50-half)+'%',width=(2*half)+'%';
    if(band.style.left!==start)band.style.left=start;
    if(band.style.width!==width)band.style.width=width;
  }
  const marker=$('pitchIndicator');
  if(marker.dataset.match!==state)marker.dataset.match=state;
  if(!current||!Number.isFinite(current.cents)){
    tunerNeedle=null;tunerNeedleKey='';if(!marker.hidden)marker.hidden=true;return;
  }
  const key=target?'target:'+target:'nearest:'+current.name;
  const value=Math.max(-50,Math.min(50,difference?difference.cents:current.cents));
  // M-2-002: per-display-update gain; only the clamped visual needle is smoothed.
  // At the existing 100ms measurement cadence: instant, ~0.3s, ~0.7s, ~2.2s to 90%.
  const alpha=({instant:1,fast:.65,normal:.30,smooth:.10})[$('tunerResponse').value]??1;
  tunerNeedle=reset||tunerNeedle===null||key!==tunerNeedleKey?value:tunerNeedle+alpha*(value-tunerNeedle);
  tunerNeedleKey=key;
  const left=(50+tunerNeedle)+'%';
  if(marker.style.left!==left)marker.style.left=left;
  if(marker.hidden)marker.hidden=false;
}
// M-2-004: playback-only parameters; not stored with measurement or research data.
function referenceDurationSeconds(){
  const value=$('referenceDuration').value;
  if(value==='continuous')return null;
  if(value==='custom'){
    const n=Number($('referenceCustomSeconds').value);
    return Number.isInteger(n)&&n>=1&&n<=60?n:undefined;
  }
  return ['1','3','5','10','30'].includes(value)?Number(value):undefined;
}
// S2-V: same output curve verified in A0 v1.3; no automatic gain compensation.
function outputLevelFromPercent(value){
  const p=Number.isFinite(value)?Math.max(0,Math.min(100,value)):0;
  return p<=1?p*.01:.01+(p-1)*.79/99;
}
function referenceVolumeLevel(){return outputLevelFromPercent(Number($('referenceVolume').value));}
// D-003-V1: retain the exact old curve through 75%; extend only upper range.
function metroVolumeLevel(percent){
  const p=Number.isFinite(percent)?Math.max(0,Math.min(100,percent)):0;
  const knee=.65*outputLevelFromPercent(75);
  return p<=75?.65*outputLevelFromPercent(p):knee+(p-75)/25*(.8-knee);
}
function syncReferenceControls(){
  const job=referencePlayback,custom=$('targetNote').value==='custom',locked=held||Boolean(job);
  $('targetCustomField').hidden=!custom;
  $('targetNote').disabled=locked;$('targetCustomHz').disabled=!custom||locked;
  $('ref').disabled=locked;
  $('targetTolerance').disabled=locked;$('tunerResponse').disabled=locked;
  const customDuration=$('referenceDuration').value==='custom';
  $('referenceCustomField').hidden=!customDuration;
  $('referenceDuration').disabled=locked;
  $('referenceCustomSeconds').disabled=locked||!customDuration;
  $('referenceVolume').disabled=held||audioUnavailable()||Boolean(job&&(!job.started||job.finishing||job.alternate));
  const volume=Number($('referenceVolume').value);
  setText('referenceVolumeValue',volume+'%'+(volume===0?'（無音）':''));
  $('referencePlay').disabled=!canStartOutput()||!targetFrequency()||referenceDurationSeconds()===undefined;
  $('referenceAlternate').disabled=!canStartOutput(true)||!targetFrequency()||referenceDurationSeconds()===undefined;
  syncAudioUi();
  $('referenceStop').disabled=!job||job.finishing;
  metroSyncControls();
}
function describeReferenceAvailability(){
  if(referencePlayback)return;
  const duration=referenceDurationSeconds();
  setText('referenceStatus',metroAudioJob?'基準音はメトロノーム停止後に再生できます。':!canStartOutput()?'基準音を開始できません。測定・音声設定を確認してください。':!targetFrequency()?($('targetNote').value==='custom'?'200〜12,000 Hzの数値を入力してください。':'目標音を選んでください。'):duration===undefined?'1〜60秒の整数を入力してください。':duration===null?'停止ボタンまで連続再生できます。':'基準音を'+duration+'秒再生できます。');
}
function refreshTargetSettings(reset=false){
  updateTunerDisplay(reset);syncReferenceControls();describeReferenceAvailability();
}
// M-2-003: keep automatic microphone routing; request playback only for a tone.
function setAudioSessionType(type){
  try{
    if(navigator.audioSession&&navigator.audioSession.type!==type)navigator.audioSession.type=type;
  }catch{} // Unsupported or restricted browsers retain their automatic routing.
}
// R-05-01 STEP 1: exclusive ownership of one Web Audio context; mic aliases remain local to measurement.
let duplexEnabled=false,micJob=null,sharedAudio=null,audioClosing=false,audioFault=false,audioGeneration=0,outputTailUntil=0;
function audioOutputBusy(){return !!(referencePlayback||metroAudioJob||rhythmAudioJob);}
function outputContaminated(){return audioOutputBusy()||performance.now()<outputTailUntil;}
// R-05-01 S2: selected/requested/actual AEC are deliberately separate; profile follows selection, never reported actual.
let aecSelected=false;
const audioVolumeLegacyKey='whistle-lab-dev-audio-volumes-v1';
const audioVolumeKey='whistle-lab-dev-audio-volumes-v2';
const metroCorrectionKey='whistle-lab-dev-metro-correction-v1';
let metroCorrection=100,metroCorrectionDirty=false,metroCorrectionStorage='';
function validMetroCorrection(v){return Number.isInteger(v)&&v>=25&&v<=100;}
function loadMetroCorrection(){
  try{const raw=localStorage.getItem(metroCorrectionKey);if(raw===null)return;
    const saved=JSON.parse(raw);if(saved?.version!==1||!validMetroCorrection(saved.percent))throw Error('形式不一致');
    metroCorrection=saved.percent;
  }catch{metroCorrectionStorage='補正を読み込めません。100%（補正なし）を使用します。';}
}
function flushMetroCorrection(){
  if(!metroCorrectionDirty)return;
  try{localStorage.setItem(metroCorrectionKey,JSON.stringify({version:1,percent:metroCorrection}));metroCorrectionDirty=false;metroCorrectionStorage='補正を保存しました。';}
  catch{metroCorrectionStorage='補正を保存できません。今回のみ適用します。';}
  setText('metroCorrectionStorage',metroCorrectionStorage);
}
// Follow the requested profile; apply attenuation during pending/active/stopping mic jobs.
function metroCorrectionActive(){return aecSelected&&!!micJob?.aecRequested;}
function metroEffectiveLevel(percent){return metroVolumeLevel(percent)*(metroCorrectionActive()?metroCorrection/100:1);}
function syncMetroCorrection(){
  const enabled=aecSelected&&duplexEnabled,visual=$('metroSound').value==='visual';
  practiceHidden('metroCorrectionPanel',!enabled);
  practiceDisabled('metroCorrection',!enabled||visual||audioUnavailable()||metro.phase==='starting'||metro.phase==='stopping');
  if($('metroCorrection').value!==String(metroCorrection))$('metroCorrection').value=String(metroCorrection);
  setText('metroCorrectionValue',metroCorrection+'%');
  setText('metroCorrectionState',!enabled||visual?'補正なし':metroCorrectionActive()?(active&&!micJob?.stopping?'マイク測定中・補正適用':'マイク切り替え中・補正適用'):'マイク停止中・補正なし');
  setText('metroCorrectionStorage',metroCorrectionStorage);
  const job=metroAudioJob;
  if(job&&metro.phase==='running'&&!job.finishing&&job.volumeBus){
    const level=metroEffectiveLevel(job.config.volume);
    if(Math.abs(job.volumeRamp.to-level)>1e-10){
      try{rampVolumeBus(job,level,.15);}catch(e){void metroStop('音量補正エラー：'+e.message);}
    }
  }
}
function saveMetroCorrection(){
  const el=$('metroCorrection'),v=Number(el.value);
  if(el.disabled||!validMetroCorrection(v)){el.value=String(metroCorrection);return;}
  metroCorrection=v;metroCorrectionDirty=true;metroCorrectionStorage='補正の保存待ち。';
  syncMetroCorrection();
  if(volumeSaveTimer!==null)clearTimeout(volumeSaveTimer);
  volumeSaveTimer=setTimeout(flushVolumeProfiles,150);
}
const volumeDefaults={offRef:1,offMetro:1,onRef:1,onMetro:1};
let volumeProfiles={...volumeDefaults},volumeStorageStatus='音量設定はこのブラウザに自動保存します。';
function validVolume(v){return typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=100;}
// Convert each legacy slider to the highest whole-percent setting that does not exceed its old peak gain.
function migrateLegacyVolume(value,kind){
  const oldGain=.05*value/100;
  const newGain=kind.endsWith('Ref')?outputLevelFromPercent:metroVolumeLevel;
  for(let p=100;p>=0;p--)if(newGain(p)<=oldGain)return p;
  return 0;
}
function loadVolumeProfiles(){
  try{
    const raw=localStorage.getItem(audioVolumeKey);
    if(raw!==null){
      const saved=JSON.parse(raw);if(!saved||saved.version!==2||!saved.volumes||typeof saved.volumes!=='object')throw Error('形式不一致');
      let partial=false;for(const k of Object.keys(volumeDefaults)){if(validVolume(saved.volumes[k]))volumeProfiles[k]=saved.volumes[k];else partial=true;}
      if(partial)volumeStorageStatus='一部の音量設定を読み込めないため、その項目だけ低い初期値を使用しています。';
      return;
    }
    const oldRaw=localStorage.getItem(audioVolumeLegacyKey);if(oldRaw===null)return;
    const saved=JSON.parse(oldRaw);if(!saved||saved.version!==1||!saved.volumes||typeof saved.volumes!=='object')throw Error('旧形式不一致');
    let partial=false;for(const k of Object.keys(volumeDefaults)){if(validVolume(saved.volumes[k]))volumeProfiles[k]=migrateLegacyVolume(saved.volumes[k],k);else partial=true;}
    volumeStorageStatus=(partial?'一部の旧設定は低い初期値を使用。':'旧音量を安全側に換算しました。')+' 新しい音量は小さめから調整してください。';
    try{localStorage.setItem(audioVolumeKey,JSON.stringify({version:2,volumes:volumeProfiles}));}
    catch{volumeStorageStatus='旧音量を安全側に換算しましたが、保存できません。次回も旧設定から換算します。';}
  }catch{volumeStorageStatus='音量設定を読み込めません。低い初期値を使用しています。';}
}
function profileKey(kind){return (aecSelected?'on':'off')+kind;}
function applyVolumeProfiles(){
  $('referenceVolume').value=String(volumeProfiles[profileKey('Ref')]);
  $('metroVolume').value=String(volumeProfiles[profileKey('Metro')]);
  $('rhythmVolume').value=$('metroVolume').value;
}
// S2-V2: per-output master gain, independent of tone/beat envelopes. Ramp only the bus, never the audio clock.
const LIVE_VOLUME_RAMP=.03;
function initVolumeBus(job,level){
  const bus=job.volumeBus=job.audio.createGain(),t=job.audio.currentTime;
  bus.gain.setValueAtTime(level,t);job.volumeRamp={from:level,to:level,start:t,end:t};
  bus.connect(job.audio.destination);
}
function rampVolumeBus(job,level,duration=LIVE_VOLUME_RAMP){
  if(!job?.volumeBus||job.finishing||!Number.isFinite(level)||level<0||level>.8)throw Error('音量変更できません。');
  const t=job.audio.currentTime,r=job.volumeRamp;
  const from=t>=r.end?r.to:r.from+(r.to-r.from)*Math.max(0,Math.min(1,(t-r.start)/(r.end-r.start)));
  const param=job.volumeBus.gain;
  // Re-anchor to the previous ramp's value at current audio time, including rapid slider gestures.
  param.cancelScheduledValues(t);param.setValueAtTime(from,t);param.linearRampToValueAtTime(level,t+duration);
  job.volumeRamp={from,to:level,start:t,end:t+duration};
}
let volumeSaveTimer=null,volumeDirty=false;
function flushVolumeProfiles(){
  if(volumeSaveTimer!==null){clearTimeout(volumeSaveTimer);volumeSaveTimer=null;}
  flushMetroCorrection();
  if(!volumeDirty)return;
  try{localStorage.setItem(audioVolumeKey,JSON.stringify({version:2,volumes:volumeProfiles}));volumeDirty=false;volumeStorageStatus='音量設定を保存しました。';}
  catch{volumeStorageStatus='音量設定を保存できません。今回の調整はページ内でのみ有効です。';}
  setText('volumeStorageStatus',volumeStorageStatus);
}
function saveVolume(kind,id){
  const el=$(id),k=profileKey(kind),v=Number(el.value),job=kind==='Ref'?referencePlayback:(metroAudioJob||rhythmAudioJob);
  if(el.disabled||!validVolume(v)){el.value=String(volumeProfiles[k]);return;}
  if(job){
    try{
      if(kind==='Ref'){
        if(!job.started||job.alternate||job.finishing)throw Error('基準音の音量を変更できません。');
        const level=outputLevelFromPercent(v);rampVolumeBus(job,level);job.level=level;renderReferencePlaying(job);
      }else if(job===rhythmAudioJob){
        if(rhythm.phase!=='running'||job.finishing)throw Error('クリックの音量を変更できません。');
        rampVolumeBus(job,metroVolumeLevel(v));job.config.volume=v;
      }else{
        if(metro.phase!=='running'||job.finishing)throw Error('クリックの音量を変更できません。');
        rampVolumeBus(job,metroEffectiveLevel(v));job.config.volume=v;
        setText('metroStatus',v===0?'音声メトロノーム動作中（無音設定）。':'音声メトロノーム動作中。');
      }
    }catch(e){
      el.value=String(volumeProfiles[k]);
      if(kind==='Ref')void finishReferenceTone(job,'音量変更エラー：'+e.message);
      else if(job===rhythmAudioJob)void rhythmFinish('音量変更エラー：'+e.message);
      else void metroStop('音量変更エラー：'+e.message);
      return;
    }
  }
  volumeProfiles[k]=v;
  if(kind==='Metro'){$('metroVolume').value=$('rhythmVolume').value=String(v);setText('metroVolumeValue',v+'%');setText('rhythmVolumeValue',v+'%');}
  volumeDirty=true;volumeStorageStatus='音量設定の保存待ち。';setText('volumeStorageStatus',volumeStorageStatus);
  if(volumeSaveTimer!==null)clearTimeout(volumeSaveTimer);
  volumeSaveTimer=setTimeout(flushVolumeProfiles,150);
}

function aecSupport(){try{const v=navigator.mediaDevices?.getSupportedConstraints?.();return v&&typeof v==='object'?v.echoCancellation===true:null;}catch{return null;}}
function aecActual(job=micJob){return job?.aecActual??null;}
function aecText(v){return v===true?'ON':v===false?'OFF':v==='all'?'全再生音モード':v==='remote-only'?'リモート音のみ':v==null?'未確認':'不明';}
function aecStatus(){
  if(!micJob)return 'マイク停止中';
  if(!micJob.stream||!active)return '取得待ち';
  const actual=aecActual(),requested=micJob.aecRequested;
  if(actual===requested)return '設定一致';
  if(requested&&actual==='all')return '全再生音モード（効果は未確認）';
  if(requested&&actual==='remote-only')return 'アプリ再生音の除去は未確認';
  if(actual===null)return aecSupport()===false?'非対応・適用未確認':'適用未確認';
  return '設定不一致';
}
function researchBlocked(){const actual=aecActual();return (rhythmBusy()&&!!micJob?.rhythm)||outputContaminated()||!!micJob&&(micJob.aecRequested===true||actual===true||typeof actual==='string');}
function audioSettingsLocked(){return !!(micJob||referencePlayback||metroAudioJob||sharedAudio||audioClosing||audioFault||rhythmBusy());}
function syncAecUi(){
  $('aecMode').checked=aecSelected;$('aecMode').disabled=!duplexEnabled||audioSettingsLocked();
  const supported=aecSupport();
  setText('aecSupport','対応状況：'+(supported===true?'対応':supported===false?'非対応':'未確認'));
  setText('aecStatus','選択：'+aecText(aecSelected)+' / 要求：'+aecText(micJob?.aecRequested)+' / 実際：'+aecText(aecActual())+'（'+aecStatus()+'）');
  setText('volumeStorageStatus',volumeStorageStatus);
  const label='AEC '+(aecSelected?'ON':'OFF')+'用';
  setText('referenceProfile',label);setText('metroProfile',label);
}
function selectAecMode(){
  if(!duplexEnabled||audioSettingsLocked()){$('aecMode').checked=aecSelected;return;}
  flushVolumeProfiles();aecSelected=$('aecMode').checked;applyVolumeProfiles();metroRenderConfig();syncReferenceControls();describeReferenceAvailability();
}
loadVolumeProfiles();loadMetroCorrection();applyVolumeProfiles();
function audioUnavailable(){return audioClosing||audioFault;}
function canStartMic(internalRhythm=false){
  return !micJob&&!audioUnavailable()&&!document.hidden&&(!rhythmBusy()||internalRhythm)&&
    (!audioOutputBusy()||(duplexEnabled&&!referencePlayback?.alternate));
}
function canStartOutput(alternate=false){
  return !audioOutputBusy()&&!audioUnavailable()&&!document.hidden&&!rhythmBusy()&&!noiseTrial&&!held&&
    (!micJob||(duplexEnabled&&!alternate&&!micJob.stopping));
}
function syncAudioUi(){
  const locked=audioSettingsLocked();
  $('duplexMode').checked=duplexEnabled;$('duplexMode').disabled=locked;
  setControlDisabled('start',!canStartMic());setControlDisabled('stop',!micJob||micJob.stopping);
  setText('state',micJob?(micJob.stopping?'終了処理中':active?(held?'ホールド中':'測定中'):'起動中'):'停止中');
  const warning=!!micJob&&researchBlocked()||duplexEnabled&&audioOutputBusy();
  const message=audioFault?'音声終了エラー：ページを開き直してください。':micJob?.rhythm?'リズム練習専用：通常の研究測定・添付は停止中。':warning?'再生音またはAEC処理の影響：研究集計・測定値添付・雑音測定を一時停止。':duplexEnabled?'同時使用 ON（練習用・AEC '+(aecSelected?'ON':'OFF')+'）':'同時使用 OFF（従来の測定）';
  syncAecUi();
  for(const id of ['duplexHint','duplexMeasureHint','duplexAnalysisHint'])setText(id,message);
  $('noiseStart').disabled=!active||held||researchBlocked();
  if(warning){setControlDisabled('capture',true);setControlDisabled('hold',true);}
}
function setDuplexMode(){
  if($('duplexMode').disabled){$('duplexMode').checked=duplexEnabled;return;}
  flushVolumeProfiles();duplexEnabled=$('duplexMode').checked;if(!duplexEnabled){aecSelected=false;applyVolumeProfiles();metroRenderConfig();}syncReferenceControls();describeReferenceAvailability();
}
function audioTimeout(p,ms=5000){
  let timer;return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('音声起動がタイムアウトしました。')),ms);})]).finally(()=>clearTimeout(timer));
}
function acquireAudio(job,kind){
  if(audioUnavailable())throw Error('音声終了処理中または異常状態です。');
  if(!sharedAudio){
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!AC)throw Error('Web Audio非対応です。');
    setAudioSessionType(duplexEnabled?'play-and-record':kind==='mic'?'auto':'playback');
    let c;try{c=new AC();}catch(e){setAudioSessionType('auto');throw e;}
    const group=sharedAudio={c,owners:new Set(),generation:++audioGeneration,ready:null};
    c.addEventListener?.('statechange',()=>{
      if(sharedAudio!==group||audioClosing)return;
      if(['interrupted','closed','suspended'].includes(c.state)&&(active||referencePlayback?.started||metro.phase==='running'||rhythmBusy()))void stopAllAudio('音声処理が中断されました。');
    });
    group.ready=c.state==='running'?Promise.resolve():audioTimeout(c.resume());
  }
  const group=sharedAudio;group.owners.add(job);job.audioGroup=group;
  return group;
}
async function releaseAudio(job){
  const group=job?.audioGroup;if(!group)return;job.audioGroup=null;
  group.owners.delete(job);if(group!==sharedAudio||group.owners.size||audioClosing)return;
  audioClosing=true;
  try{if(group.c.state!=='closed')await audioTimeout(group.c.close());if(sharedAudio===group)sharedAudio=null;setAudioSessionType('auto');}
  catch{audioFault=true;}
  finally{audioClosing=false;syncReferenceControls();describeReferenceAvailability();}
}
function markOutputEnd(){outputTailUntil=performance.now()+250;if(active&&!held){clearDetection();breakRun();renderSessionStats();}}
async function stopAllAudio(reason='画面を離れたため停止しました。'){
  const tasks=[];
  if(rhythmBusy())tasks.push(rhythmFinish(reason,false));
  tasks.push(stop());
  if(referencePlayback)tasks.push(finishReferenceTone(referencePlayback,reason));
  if(metro.phase!=='idle')tasks.push(metroStop(reason));
  await Promise.allSettled(tasks);
}
function referenceWave(hz,duration=1,level=.05,loop=false){
  // Finite PCM preserves exact frequency and envelope. The continuous buffer
  // uses an integer number of cycles near 4s to avoid a discontinuous loop seam.
  const rate=48000,cycles=loop?Math.round(hz*duration):0;
  const samples=loop?Math.round(rate*cycles/hz):rate*duration;
  const actualHz=loop?cycles*rate/samples:hz;
  const buffer=new ArrayBuffer(44+samples*2),d=new DataView(buffer);
  const str=(offset,value)=>{for(let i=0;i<value.length;i++)d.setUint8(offset+i,value.charCodeAt(i));};
  str(0,'RIFF');d.setUint32(4,36+samples*2,true);str(8,'WAVE');str(12,'fmt ');
  d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);
  d.setUint32(24,rate,true);d.setUint32(28,rate*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);
  str(36,'data');d.setUint32(40,samples*2,true);
  for(let i=0;i<samples;i++){
    const t=i/rate,envelope=loop?1:Math.max(0,Math.min(1,t/.03,(duration-t)/.06));
    d.setInt16(44+i*2,Math.round(32767*level*envelope*Math.sin(2*Math.PI*actualHz*t)),true);
  }
  return new Blob([buffer],{type:'audio/wav'});
}
async function finishReferenceTone(job,message){
  if(referencePlayback!==job||job.finishing)return;
  job.finishing=true;flushVolumeProfiles();syncReferenceControls();setText('referenceRemaining','終了処理中');
  try{job.osc?.stop();}catch{}
  try{job.osc?.disconnect();job.gain?.disconnect();job.volumeBus?.disconnect();}catch{}
  try{
    if(job.media){
      job.media.onended=null;job.media.onerror=null;
      job.media.pause();job.media.removeAttribute('src');job.media.load();
    }
    if(job.url){URL.revokeObjectURL(job.url);job.url=null;}
    if(job.alternate)setAudioSessionType('auto');else await releaseAudio(job);
  }catch{
    // If cleanup fails, stay locked rather than start measuring playback.
    setText('referenceStatus','音声出力を終了できません。ページを開き直してください。');return;
  }
  if(referencePlayback!==job)return;
  referencePlayback=null;markOutputEnd();
  syncReferenceControls();setText('referenceRemaining','—');setText('referenceStatus',message);
}
function renderReferencePlaying(job){setText('referenceStatus',job.hz.toFixed(2)+' Hzを再生中'+(job.alternate?'（別方式）':'')+(job.level===0?'（無音設定）':'。'));}
function referenceStarted(job,hz,alternate){
  if(referencePlayback!==job||job.finishing)return;
  job.started=true;
  syncReferenceControls();renderReferencePlaying(job);
  if(job.duration===null){setText('referenceRemaining','連続再生中');return;}
  // Read the real playback clock; no decrement based on timer tick counts.
  const update=()=>{
    if(referencePlayback!==job||job.finishing)return;
    const elapsed=job.media?job.media.currentTime:job.audio.currentTime-job.startTime;
    const remain=Math.ceil(Math.max(0,job.duration-(Number.isFinite(elapsed)?elapsed:0)));
    setText('referenceRemaining',Math.floor(remain/60)+':'+String(remain%60).padStart(2,'0'));
    setTimeout(update,200);
  };
  update();
  // Finite-play watchdog starts only after playback starts; continuous never uses it.
  setTimeout(()=>{if(referencePlayback===job&&!job.finishing)finishReferenceTone(job,'基準音を終了しました。');},job.duration*1000+2500);
}
async function playReferenceTone(alternate=false){
  const hz=targetFrequency(),duration=referenceDurationSeconds(),level=referenceVolumeLevel();
  if(!hz||duration===undefined||!canStartOutput(alternate))return;
  const job={audio:null,osc:null,gain:null,volumeBus:null,volumeRamp:null,media:null,url:null,finishing:false,started:false,duration,level,hz,startTime:0,alternate};
  referencePlayback=job;if(active&&!held){clearDetection();breakRun();renderSessionStats();}
  syncReferenceControls();setText('referenceRemaining','準備中');setText('referenceStatus','基準音を準備しています。');
  // Bound a stalled resume/play; do not report an inaudible output as proven audible.
  setTimeout(()=>{if(referencePlayback===job&&!job.finishing&&!job.started)finishReferenceTone(job,'再生できません：応答がありません。別方式または再試行を選んでください。');},5000);
  try{
    if(alternate){
      setAudioSessionType('playback');
      // Explicit user gesture; independent HTML media path if Web Audio is silent.
      if(typeof window.Audio!=='function')throw Error('別方式に対応していません。');
      job.url=URL.createObjectURL(referenceWave(hz,job.duration??4,job.level,job.duration===null));
      const media=job.media=new window.Audio(job.url);
      media.loop=job.duration===null;
      media.onended=()=>finishReferenceTone(job,'基準音の再生が終了しました（別方式）。');
      media.onerror=()=>finishReferenceTone(job,'再生できません：別方式の音声エラー。');
      await media.play();
      if(referencePlayback!==job||job.finishing)return;
      referenceStarted(job,hz,true);
      return;
    }
    const group=acquireAudio(job,'reference');job.audio=group.c;await group.ready;
    if(referencePlayback!==job||job.finishing)return;
    if(job.audio.state!=='running')throw Error('音声出力を開始できません。');
    if(hz>=job.audio.sampleRate/2)throw Error('この端末の再生可能範囲を超えています。');
    const osc=job.osc=job.audio.createOscillator(),gain=job.gain=job.audio.createGain(),t=job.audio.currentTime;
    osc.type='sine';osc.frequency.setValueAtTime(hz,t);
    initVolumeBus(job,job.level);
    gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(1,t+.03);
    if(job.duration!==null){gain.gain.setValueAtTime(1,t+job.duration-.06);gain.gain.linearRampToValueAtTime(0,t+job.duration);}
    osc.connect(gain);gain.connect(job.volumeBus);
    osc.onended=()=>finishReferenceTone(job,'基準音の再生が終了しました。無音の場合は別方式を試してください。');
    job.startTime=t;osc.start(t);if(job.duration!==null)osc.stop(t+job.duration);
    referenceStarted(job,hz,false);
  }catch(e){await finishReferenceTone(job,'再生できません：'+e.message);}
}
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
  setText('confidence',q.title);
  if($('confidence').dataset.quality!==q.key)$('confidence').dataset.quality=q.key;
  setText('confidenceDetail',q.detail+' 音程精度の保証ではありません。');
}
function clearDetection(displayTime=null){
  current=null;stable=0;previous=0;
  setAcoustic(null,displayTime);
  breakRun();
  setControlDisabled('hold',true);
  setControlDisabled('capture',true);
  setText('note','—');setText('freq','— Hz');setText('cent','— cent');
  updateTunerDisplay(true);
  showQuality(detectionConfidence(null,0,sensitivity));
}
function resetNoiseUi(){
  noiseTrial=null;ambientProfile=null;
  setText('noiseLevel','—');
  $('noiseProgress').value=0;$('noiseProgress').hidden=true;
  setText('noiseStart','環境雑音を測定');$('noiseStart').disabled=!active;$('noiseReset').disabled=true;
  setText('noiseStatus',active?'口笛を止めて環境雑音を測定できます。':'マイク開始後に測定できます。');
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
  setText('noiseStart','環境雑音を測定');$('noiseStart').disabled=!active;$('noiseReset').disabled=!active||!ambientProfile;
  setText('noiseStatus',message);syncReferenceControls();describeReferenceAvailability();
}
function toggleNoise(){
  if(!active||!ctx||!an||held||researchBlocked())return;
  if(noiseTrial){cancelNoise(ambientProfile?'環境雑音の再測定を中止しました。前回の測定値を使用します。':'環境雑音測定を中止しました。');return;}
  noiseTrial=makeNoiseTrial(ctx.sampleRate,an.fftSize);
  clearDetection();
  $('noiseProgress').value=0;$('noiseProgress').hidden=false;
  setText('noiseStart','雑音測定を中止');$('noiseReset').disabled=true;
  setText('noiseStatus','口笛を吹かずにお待ちください（約2秒）。');syncReferenceControls();describeReferenceAvailability();
}
function collectNoise(data,rms){
  if(!noiseTrial)return;
  noiseTrial.frames.push(new Float32Array(data));noiseTrial.rms.push(rms);
  $('noiseProgress').value=noiseTrial.frames.length;
  if(noiseTrial.frames.length<NOISE_FRAMES)return;
  const result=finishNoiseTrial(noiseTrial);
  if(result){
    ambientProfile=result;setText('noiseLevel',result.rms.toFixed(1));
    cancelNoise('環境雑音を測定しました。現在の検出条件に反映します。');
  }else{
    cancelNoise(ambientProfile?'環境音の変動が大きいため、前回の測定値を維持しました。':'環境音の変動が大きいため、再測定してください。');
  }
}
function showStatus(s){setText('status',s);}
// STEP 8-4-D-01: session-only analysis. No change to persisted research data.
const HISTORY_MS=30000, MAX_GAP_MS=250, STABLE_MS=500, STABLE_SPAN=35;
let held=false,lastSpectrum=null;
// D-001: preserve the raw history and render a separate display-only series.
const historyView={seconds:5,fps:30,smooth:65,width:2,clock:null,lastDraw:-Infinity};
let session={};
function newSession(){return {instant:0,instantLow:0,highestStable:0,lowestStable:0,stableHighAfter:-Infinity,stableLowAfter:-Infinity,longest:0,longestStart:null,longestSeen:false,duration:0,start:null,last:null,t:null,run:[],history:[],stats:null,segment:0};}
session=newSession();
function pitchStats(points){
  if(!points.length)return null;
  const cents=points.map(p=>1200*Math.log2(p.hz));
  const mean=cents.reduce((a,b)=>a+b,0)/cents.length;
  return {hz:Math.pow(2,mean/1200),std:Math.sqrt(cents.reduce((a,b)=>a+(b-mean)**2,0)/cents.length),span:Math.max(...cents)-Math.min(...cents)};
}
function breakRun(){
  if(session.last!==null)session.segment++;
  session.start=null;session.longestStart=null;session.last=null;session.run=[];session.duration=0;session.stats=null;
  renderSessionStats();
}
function trackFrame(t,hz,quality='none'){
  if(!Number.isFinite(t)||held)return;
  if(session.t!==null&&t<=session.t)return;
  session.t=t;
  const valid=Number.isFinite(hz)&&hz>0;
  if(!valid){breakRun();}
  else{
    if(session.last===null||t-session.last>MAX_GAP_MS){
      session.start=t;session.longestStart=t;session.run=[];session.segment++;
    }
    session.last=t;
    if(session.start===null)session.start=t;
    if(session.longestStart===null)session.longestStart=t;
    session.duration=(t-session.start)/1000;
    session.longestSeen=true;
    session.longest=Math.max(session.longest,(t-session.longestStart)/1000);
    session.instant=Math.max(session.instant,hz);
    session.instantLow=session.instantLow>0?Math.min(session.instantLow,hz):hz;
    session.run.push({t,hz,quality});
    session.run=session.run.filter(p=>p.t>=t-1100);
    const recent=session.run.filter(p=>p.t>=t-1000);
    session.stats=recent.length>=4&&t-recent[0].t>=STABLE_MS?pitchStats(recent):null;
    // Shortest trailing interval spanning >= 0.5 seconds, with no weak or missing frames.
    let i=session.run.length-1;
    while(i>0&&t-session.run[i].t<STABLE_MS)i--;
    const window=session.run.slice(i);
    if(window.length>=4&&t-window[0].t>=STABLE_MS&&window.every(p=>p.quality==='medium'||p.quality==='high')){
      const result=pitchStats(window);
      if(result.span<=STABLE_SPAN){
        if(window[0].t>session.stableHighAfter)session.highestStable=Math.max(session.highestStable,result.hz);
        if(window[0].t>session.stableLowAfter)session.lowestStable=session.lowestStable>0?Math.min(session.lowestStable,result.hz):result.hz;
      }
    }
  }
  session.history.push({t,hz:valid?hz:null,segment:session.segment});
  session.history=session.history.filter(p=>p.t>=t-HISTORY_MS).slice(-310);
  renderSessionStats();
}
function formatPeak(hz){
  return hz>0?noteOf(hz,Number($('ref').value)).name+' / '+hz.toFixed(1)+' Hz':'—';
}
function formatRange(low,high){
  return low>0&&high>=low?(12*Math.log2(high/low)).toFixed(2)+' 半音':'—';
}
const metricResetLabels={InstantMin:'瞬間最低音',InstantMax:'瞬間最高音',StableMin:'安定最低音',StableMax:'安定最高音',InstantRange:'瞬間上下限',StableRange:'安定上下限',Duration:'連続検出時間',Longest:'最長連続検出時間'};
function metricPresence(){
  return {InstantMin:session.instantLow>0,InstantMax:session.instant>0,StableMin:session.lowestStable>0,StableMax:session.highestStable>0,InstantRange:session.instantLow>0||session.instant>0,StableRange:session.lowestStable>0||session.highestStable>0,Duration:session.start!==null,Longest:session.longestSeen};
}
function renderSessionStats(){
  const values={
    instantMin:formatPeak(session.instantLow),instantMax:formatPeak(session.instant),
    stableMin:formatPeak(session.lowestStable),stableMax:formatPeak(session.highestStable),
    instantRange:formatRange(session.instantLow,session.instant),stableRange:formatRange(session.lowestStable,session.highestStable),
    duration:session.start===null?'—':session.duration.toFixed(1)+' s',
    longest:session.longestSeen?session.longest.toFixed(1)+' s':'—'
  };
  for(const [id,value] of Object.entries(values)){
    setText(id,value);setText('measure'+id[0].toUpperCase()+id.slice(1),value);
  }
  for(const [id,present] of Object.entries(metricPresence())){
    const btn=$('reset'+id),disabled=held||!present;
    if(btn.disabled!==disabled)btn.disabled=disabled;
  }
  setText('pitchStd',session.stats?session.stats.std.toFixed(1)+' cent':'—');
  setText('pitchSpan',session.stats?session.stats.span.toFixed(1)+' cent':'—');
}
function resetSessionMetric(id){
  if(held||!Object.prototype.hasOwnProperty.call(metricResetLabels,id)||!metricPresence()[id])return;
  const after=session.t??-Infinity;
  if(id==='InstantMin'||id==='InstantRange')session.instantLow=0;
  if(id==='InstantMax'||id==='InstantRange')session.instant=0;
  if(id==='StableMin'||id==='StableRange'){session.lowestStable=0;session.stableLowAfter=after;}
  if(id==='StableMax'||id==='StableRange'){session.highestStable=0;session.stableHighAfter=after;}
  if(id==='Duration'){session.start=null;session.duration=0;}
  if(id==='Longest'){session.longest=0;session.longestStart=null;session.longestSeen=false;}
  setText('metricResetStatus',metricResetLabels[id]+'をリセットしました。');
  renderSessionStats();
}
for(const id of Object.keys(metricResetLabels))$('reset'+id).addEventListener('click',()=>resetSessionMetric(id));
function setHold(value){
  if(value&&(!active||!current||noiseTrial||researchBlocked()))return;
  if(held===value)return;
  held=value;
  setText('hold',held?'ホールド解除':'測定値ホールド');
  $('hold').setAttribute('aria-pressed',String(held));
  $('analysisHold').setAttribute('aria-pressed',String(held));
  setText('holdStatus',held?'ホールド中：表示・集計を一時停止しています。マイクは動作中です。':'測定値ホールドで表示・集計を固定できます。');
  $('sensitivity').disabled=held;$('ref').disabled=held;$('range').disabled=held;
  $('noiseStart').disabled=!active||held||researchBlocked();
  $('noiseReset').disabled=!active||held||!ambientProfile;
  setText('state',held?'ホールド中':active?'測定中':'停止中');
  if(!held){clearDetection();setText('level','—');}
  renderSessionStats();syncReferenceControls();
  if(viewName==='analysis')redrawAnalysis();
}
function resetAnalysis(){
  if(held)setHold(false);
  session=newSession();lastSpectrum=null;historyView.clock=null;historyView.lastDraw=-Infinity;
  setText('metricResetStatus','ホールド中はリセットできません。');
  resetAcoustic();
  setText('spectrumStatus','マイク測定を開始するとスペクトルを表示します。');
  renderSessionStats();redrawAnalysis();
}
function graphContext(id){
  const canvas=$(id),ratio=Math.min(devicePixelRatio||1,2),w=canvas.clientWidth,h=canvas.clientHeight;
  if(!w||!h)return null;
  if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);}
  const c=canvas.getContext('2d');
  c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,h);
  const palette=getComputedStyle(canvas);
  c.font='10px sans-serif';c.fillStyle=palette.getPropertyValue('--muted').trim()||'#91A8BE';
  return {c,w,h,top:12,bottom:h-24,left:44,right:w-12,line:palette.getPropertyValue('--line').trim()||'#2C455E',accent:palette.getPropertyValue('--accent').trim()||'#61D9FA'};
}
function draw(data,rate,n){
  lastSpectrum={data,rate,n};
  drawSpectrum();
}
function drawSpectrum(){
  if(!lastSpectrum)return;
  const {data,rate,n}=lastSpectrum;
  const [requestedMin,requestedMax]=$('spectrumRange').value.split(',').map(Number);
  const maxAvailable=(data.length-1)*rate/n;
  const lowHz=requestedMin,highHz=Math.min(requestedMax,maxAvailable);
  setText('spectrumStatus',highHz>lowHz?(held?'ホールド中のスペクトル（相対レベル）':'直近のスペクトル（相対レベル）'):'表示範囲に測定可能な周波数がありません。');
  const g=graphContext('spectrum');if(!g||highHz<=lowHz)return;
  const {c,h,top,bottom,left,right,line,accent}=g;
  c.lineWidth=1;c.strokeStyle=line;
  for(const db of [-100,-75,-50,-25,0]){
    const y=bottom-(db+100)/100*(bottom-top);c.beginPath();c.moveTo(left,y);c.lineTo(right,y);c.stroke();c.fillText(db,5,y+3);
  }
  for(let i=0;i<=4;i++){
    const f=lowHz+(highHz-lowHz)*i/4,x=left+(right-left)*i/4;
    const label=f>=1000?Number((f/1000).toFixed(2))+'k':String(Math.round(f));
    c.fillText(label,Math.min(x-5,right-24),h-7);
  }
  c.beginPath();c.strokeStyle=accent;c.lineWidth=1.2;
  for(let x=Math.ceil(left);x<=right;x++){
    const a=Math.max(0,Math.floor((lowHz+(x-left)/(right-left)*(highHz-lowHz))*n/rate));
    const b=Math.min(data.length-1,Math.ceil((lowHz+(x+1-left)/(right-left)*(highHz-lowHz))*n/rate));
    let db=-100;for(let i=a;i<=b;i++)db=Math.max(db,finiteDb(data[i]));
    const y=bottom-Math.min(100,Math.max(0,db+100))/100*(bottom-top);
    if(x===Math.ceil(left))c.moveTo(x,y);else c.lineTo(x,y);
  }
  c.stroke();
}
// Smooth in log-frequency (perceived pitch) space, never across gaps/segments.
// 0% returns raw points. Higher strengths increasingly suppress rapid visual changes.
function displayHistory(points,strength){
  const s=Math.max(0,Math.min(.9,Number(strength)/100||0));
  let prev=null;
  return points.map(p=>{
    if(p.hz===null){prev=null;return {...p,log:null};}
    const raw=Math.log2(p.hz);
    const linked=prev&&p.segment===prev.segment&&p.t-prev.t<=MAX_GAP_MS;
    const log=linked?s*prev.log+(1-s)*raw:raw;
    prev={...p,log};return prev;
  });
}
function updateHistoryControls(){
  const seconds=Number($('historySeconds').value),fps=Number($('historyFps').value);
  const smoothing=Number($('historySmooth').value),width=Number($('historyWidth').value);
  historyView.seconds=[3,5,10,30].includes(seconds)?seconds:5;
  historyView.fps=[10,20,30,60].includes(fps)?fps:30;
  historyView.smooth=Number.isFinite(smoothing)?Math.max(0,Math.min(90,smoothing)):65;
  historyView.width=Number.isFinite(width)?Math.max(.5,Math.min(4,width)):2;
  setText('historyTimeLabel','直近'+historyView.seconds+'秒');
  setText('historySmoothValue',historyView.smooth+'%');
  setText('historyWidthValue',historyView.width+' px');
  historyView.lastDraw=-Infinity;
  if(viewName==='analysis')drawHistory();
}
// Advance visual time on animation frames rather than jumping every FFT sample.
// Do not change the detector cadence (approximately 10 Hz).
function advanceHistory(t){
  if(!active||held||!Number.isFinite(t)||session.t===null)return;
  historyView.clock=Math.max(session.t,historyView.clock??session.t,t);
  if(viewName!=='analysis'||analysisPane!=='pitch'||t-historyView.lastDraw+.5<1000/historyView.fps)return;
  historyView.lastDraw=t;drawHistory();
}
function drawHistory(){
  const end=session.t===null?null:Math.max(session.t,historyView.clock??session.t);
  const windowMs=historyView.seconds*1000,begin=end===null?null:end-windowMs;
  const series=begin===null?[]:displayHistory(session.history,historyView.smooth).filter(p=>p.t>=begin&&p.t<=end);
  const points=series.filter(p=>p.log!==null);
  const status=points.length?(held?'ホールド中。':'直近'+historyView.seconds+'秒の検出候補。線の途切れは未検出または測定中断。'):'表示範囲に検出された音程はありません。';
  setText('historyStatus',status);
  const g=graphContext('pitchHistory');if(!g||end===null)return;
  const {c,h,top,bottom,left,right,line,accent}=g;
  const range=$('range').value.split(',').map(Number);
  const logs=points.length?points.map(p=>p.log):range.map(Math.log2);
  let lo=Math.min(...logs),hi=Math.max(...logs);
  const pad=Math.max(.12,(hi-lo)*.08);lo-=pad;hi+=pad;
  c.lineWidth=1;c.strokeStyle=line;
  for(let i=0;i<=4;i++){
    const y=bottom-(bottom-top)*i/4,hz=2**(lo+(hi-lo)*i/4);
    c.beginPath();c.moveTo(left,y);c.lineTo(right,y);c.stroke();c.fillText(Math.round(hz),3,y+3);
  }
  const divisions=historyView.seconds===3||historyView.seconds===30?3:historyView.seconds===5?5:4;
  for(let i=0;i<=divisions;i++){
    const x=left+(right-left)*i/divisions,sec=-historyView.seconds+i*historyView.seconds/divisions;
    c.fillText(i===divisions?'0 s':String(Number(sec.toFixed(1)))+' s',Math.min(x,right-18),h-7);
  }
  c.strokeStyle=accent;c.lineWidth=historyView.width;c.lineJoin='round';c.lineCap='round';c.beginPath();
  let prev=null;
  for(const p of series){
    if(p.log===null){prev=null;continue;}
    const x=left+(right-left)*(p.t-begin)/windowMs,y=bottom-(bottom-top)*(p.log-lo)/(hi-lo);
    if(!prev||p.segment!==prev.segment||p.t-prev.t>MAX_GAP_MS){c.moveTo(x,y);c.lineTo(Math.min(x+.5,right),y);}else c.lineTo(x,y);
    prev=p;
  }
  c.stroke();
}
// STEP 8-4-E-01. Secondary, read-only spectrum interpretation; never substitutes for peakOf().
const ACOUSTIC_MIN=200,ACOUSTIC_MAX=20000,HARMONIC_COUNT=8;
let acousticResult=null,spectrogramFrames=[],spectrogramCanvas=null;
function harmonicTolerance(hz,step){return Math.max(1.8*step,hz*.003);}
function spectralPeaks(data,rate,n,anchor,profile){
  const step=rate/n,first=Math.max(1,Math.ceil(ACOUSTIC_MIN/step)),last=Math.min(data.length-2,Math.floor(ACOUSTIC_MAX/step));
  const threshold=Math.max(-115,anchor.peakDb-50),peaks=[];
  const ambient=profile&&profile.rate===rate&&profile.n===n&&profile.bins?.length===data.length?profile:null;
  for(let i=first;i<=last;i++){
    const p=data[i],l=finiteDb(data[i-1]),r=finiteDb(data[i+1]);
    if(!Number.isFinite(p)||p<threshold||p<l||p<r||(p===l&&p===r))continue;
    if((p===l&&finiteDb(data[i-2])===p)||(p===r&&finiteDb(data[i+2])===p))continue;
    const local=[];for(let d=3;d<=6;d++){if(i-d>=0)local.push(finiteDb(data[i-d]));if(i+d<data.length)local.push(finiteDb(data[i+d]));}
    if(p-median(local)<7)continue;
    if(ambient&&p-Math.max(ambient.bins[i-1],ambient.bins[i],ambient.bins[i+1])<6)continue;
    const denom=l-2*p+r,shift=denom!==0?Math.max(-.5,Math.min(.5,.5*(l-r)/denom)):0;
    const hz=(i+shift)*step;
    if(hz>=ACOUSTIC_MIN&&hz<=ACOUSTIC_MAX)peaks.push({hz,db:p,bin:i});
  }
  // Keep the original selected peak in this *separate* analysis, even if thresholds differ.
  if(!peaks.some(p=>Math.abs(p.hz-anchor.hz)<=step))
    peaks.push({hz:anchor.hz,db:anchor.peakDb,bin:Math.round(anchor.hz/step)});
  const selected=peaks.find(p=>Math.abs(p.hz-anchor.hz)<=step);
  const top=peaks.sort((a,b)=>b.db-a.db).slice(0,64);
  if(selected&&!top.includes(selected)){top.pop();top.push(selected);}
  return top;
}
function acousticAnalysis(data,rate,n,anchor,range,profile=null){
  if(!anchor||!Number.isFinite(anchor.hz)||anchor.hz<=0||!Number.isFinite(anchor.peakDb)||!data?.length||!(rate>0&&n>0))return null;
  const step=rate/n,limit=Math.min(ACOUSTIC_MAX,(data.length-2)*step),min=Math.max(ACOUSTIC_MIN,range[0]),max=Math.min(limit,range[1]);
  if(anchor.hz<min||anchor.hz>max)return null;
  const peaks=spectralPeaks(data,rate,n,anchor,profile);
  const anchorPeak=peaks.find(p=>Math.abs(p.hz-anchor.hz)<=step)||{hz:anchor.hz,db:anchor.peakDb,bin:Math.round(anchor.hz/step)};
  const match=(target)=>peaks.reduce((best,p)=>Math.abs(p.hz-target)<=harmonicTolerance(target,step)&&(!best||Math.abs(p.hz-target)<Math.abs(best.hz-target))?p:best,null);
  const candidates=[anchorPeak];
  // Require a measured lower peak, not an invented subharmonic in a single tone.
  for(const p of peaks){
    if(p.hz<min||p.hz>=anchor.hz-step||p.db<anchor.peakDb-30)continue;
    const order=Math.round(anchor.hz/p.hz);
    if(order>=2&&order<=HARMONIC_COUNT&&Math.abs(anchor.hz-order*p.hz)<=harmonicTolerance(anchor.hz,step)*1.5)candidates.push(p);
  }
  const scored=candidates.map(p=>{
    const matches=Array.from({length:HARMONIC_COUNT},(_,i)=>(i+1)*p.hz<=limit?match((i+1)*p.hz):null);
    // Prefer multiple measured integer-related peaks; if tied, prefer stronger fundamental.
    const evidence=matches.filter(m=>m&&m.db>=anchor.peakDb-35).length;
    return {p,matches,evidence};
  }).sort((a,b)=>b.evidence-a.evidence||b.p.db-a.p.db);
  const best=scored[0],fund=best.p;
  const rows=Array.from({length:HARMONIC_COUNT},(_,i)=>{
    const target=(i+1)*fund.hz,available=target<=limit;
    const m=available?(i===0?fund:best.matches[i]):null;
    return {order:i+1,target,available,peak:m,relativeDb:m?m.db-fund.db:null};
  });
  // Approximate spectral power partition. Integrate +/-3 bins around detected harmonics.
  // All remaining bins include noise, leakage, harmonics beyond H8, and unrelated tones.
  const first=Math.max(1,Math.ceil(ACOUSTIC_MIN/step)),last=Math.min(data.length-1,Math.floor(limit/step));
  const mask=new Uint8Array(data.length);
  for(const row of rows)if(row.peak){
    for(let i=Math.max(first,row.peak.bin-3);i<=Math.min(last,row.peak.bin+3);i++)if(!mask[i])mask[i]=row.order===1?1:2;
  }
  let fundamentalPower=0,harmonicPower=0,otherPower=0;
  for(let i=first;i<=last;i++){
    const db=data[i],power=Number.isFinite(db)?10**(finiteDb(db)/10):0;
    if(mask[i]===1)fundamentalPower+=power;else if(mask[i]===2)harmonicPower+=power;else otherPower+=power;
  }
  const total=fundamentalPower+harmonicPower+otherPower;
  const ratios=total>0?[fundamentalPower,harmonicPower,otherPower].map(x=>100*x/total):null;
  const unrelated=peaks.filter(p=>p.db>=anchor.peakDb-15&&!rows.some(row=>row.peak&&Math.abs(row.peak.hz-p.hz)<=step)).length;
  const harmonicCount=rows.slice(1).filter(r=>r.peak).length;
  return {fund,rows,ratios,limit,harmonicCount,unrelated,anchorHz:anchor.hz};
}
function renderAcoustic(){
  const r=acousticResult;
  setText('fundamentalCandidate',r?noteOf(r.fund.hz,Number($('ref').value)).name+' / '+r.fund.hz.toFixed(1)+' Hz':'—');
  setText('harmonicStatus',!r?'ピークを検出すると表示します。':r.harmonicCount===0?'単一ピーク候補。基音か倍音かは確定できません。':r.unrelated?'整数倍の成分と他の強いピークがあります。複数音の可能性があります。':'整数倍の成分を検出しました（基音・倍音の候補）。');
  for(let i=1;i<=HARMONIC_COUNT;i++){
    const row=r?.rows[i-1];
    setText('harmHz'+i,!row?'—':!row.available?'範囲外':row.peak?row.peak.hz.toFixed(1)+' Hz':'未検出');
    setText('harmDb'+i,row?.peak?(row.relativeDb>0?'+':'')+row.relativeDb.toFixed(1)+' dB':'—');
  }
  for(const [i,id] of ['fundPower','harmPower','otherPower'].entries())setText(id,r?.ratios?r.ratios[i].toFixed(1)+'%':'—');
  setText('acousticBand',r?'200–'+Math.floor(r.limit).toLocaleString('ja-JP')+' Hz':'200–20,000 Hz（上限は機器依存）');
}
// E-001-02: keep every computed result; paint only the latest snapshot at up to 5 Hz.
const ACOUSTIC_DISPLAY_INTERVAL=200;
let lastAcousticPaint=-Infinity;
function setAcoustic(result,displayTime=null){
  acousticResult=result;
  if(viewName!=='analysis')return;
  if(displayTime===null){renderAcoustic();return;}
  if(displayTime-lastAcousticPaint>=ACOUSTIC_DISPLAY_INTERVAL){
    lastAcousticPaint=displayTime;renderAcoustic();
  }
}
function resetAcoustic(){acousticResult=null;lastAcousticPaint=-Infinity;spectrogramFrames=[];if(viewName==='analysis'){renderAcoustic();drawSpectrogram();}}
function collectSpectrogram(t,data,rate,n){
  // Quantized relative levels only. No waveform/audio recording or persistent storage.
  const bins=new Uint8Array(Math.min(data.length,Math.floor(ACOUSTIC_MAX*n/rate)+1));
  for(let i=0;i<bins.length;i++)bins[i]=Math.round(Math.max(0,Math.min(120,finiteDb(data[i])+120)));
  spectrogramFrames.push({t,step:rate/n,bins,column:null,columnKey:''});
  spectrogramFrames=spectrogramFrames.filter(f=>f.t>=t-30000).slice(-310);
}
const heatStops=[[0,9,18,31],[.25,49,38,105],[.5,143,55,108],[.75,231,121,67],[1,252,235,134]];
function heatColor(db){
  const v=Math.max(0,Math.min(1,(db+100)/80));
  let i=1;while(i<heatStops.length-1&&v>heatStops[i][0])i++;
  const a=heatStops[i-1],b=heatStops[i],q=(v-a[0])/(b[0]-a[0]);
  return [1,2,3].map(j=>Math.round(a[j]+q*(b[j]-a[j])));
}
const heatPalette=Array.from({length:121},(_,i)=>heatColor(i-120));
function specColumn(frame,limit,rows){
  const key=limit+':'+rows;if(frame.columnKey===key)return frame.column;
  const col=new Uint8Array(rows);
  for(let r=0;r<rows;r++){
    const a=Math.max(0,Math.floor(r*limit/rows/frame.step));
    const b=Math.min(frame.bins.length-1,Math.ceil((r+1)*limit/rows/frame.step)-1);
    let v=0;for(let i=a;i<=Math.max(a,b)&&i<frame.bins.length;i++)v=Math.max(v,frame.bins[i]);
    col[rows-1-r]=v;
  }
  frame.columnKey=key;frame.column=col;return col;
}
function spectrogramPixels(frames,end,seconds,limit,rows,cols){
  const data=new Uint8ClampedArray(rows*cols*4),begin=end-seconds*1000;
  let i=0;
  for(let x=0;x<cols;x++){
    const t=begin+(x+.5)*seconds*1000/cols;
    while(i+1<frames.length&&Math.abs(frames[i+1].t-t)<Math.abs(frames[i].t-t))i++;
    const f=frames[i],col=f&&Math.abs(f.t-t)<=100?specColumn(f,limit,rows):null;
    for(let y=0;y<rows;y++){
      const dst=(y*cols+x)*4,color=col?heatPalette[col[y]]:[5,10,18];
      data[dst]=color[0];data[dst+1]=color[1];data[dst+2]=color[2];data[dst+3]=255;
    }
  }
  return data;
}
function drawSpectrogram(){
  const g=graphContext('spectrogram');if(!g)return;
  const {c,h,top,bottom,left,right,line}=g;
  const seconds=Number($('specSeconds').value)===30?30:10;
  const f=spectrogramFrames[spectrogramFrames.length-1];
  const requested=Number($('specLimit').value)||12000;
  const limit=f?Math.min(requested,(f.bins.length-1)*f.step):requested;
  setText('spectrogramStatus',!f?'マイク入力の周波数成分を色で表示します。':held?'ホールド中のスペクトログラム。':'直近'+seconds+'秒。暗い空白は未取得区間。');
  if(f&&limit>0){
    const cols=seconds*10,rows=192;
    if(!spectrogramCanvas)spectrogramCanvas=document.createElement('canvas');
    if(spectrogramCanvas.width!==cols)spectrogramCanvas.width=cols;
    if(spectrogramCanvas.height!==rows)spectrogramCanvas.height=rows;
    const off=spectrogramCanvas.getContext('2d');
    const img=off.createImageData(cols,rows);
    img.data.set(spectrogramPixels(spectrogramFrames,f.t,seconds,limit,rows,cols));
    off.putImageData(img,0,0);
    c.imageSmoothingEnabled=false;c.drawImage(spectrogramCanvas,left,top,right-left,bottom-top);
  }
  c.lineWidth=1;c.strokeStyle=line;
  for(let i=0;i<=4;i++){
    const y=bottom-(bottom-top)*i/4,freq=limit*i/4;
    c.fillText(freq>=1000?Number((freq/1000).toFixed(1))+'k':Math.round(freq),3,y+3);
  }
  c.beginPath();c.moveTo(left,top);c.lineTo(left,bottom);c.lineTo(right,bottom);c.stroke();
  for(let i=0;i<=3;i++){
    const x=left+(right-left)*i/3,sec=-seconds+i*seconds/3;
    c.fillText(i===3?'0 s':Number(sec.toFixed(1))+' s',Math.min(x,right-22),h-7);
  }
}

function redrawAnalysis(){
  // Cached data is shared; repaint the visible canvas after a pane becomes visible.
  if(analysisPane==='frequency'){
    if(lastSpectrum)drawSpectrum();else graphContext('spectrum');
  }else if(analysisPane==='pitch'){drawHistory();}
  else if(analysisPane==='tone'){renderAcoustic();}
  else if(analysisPane==='time'){drawSpectrogram();}
  // Keep live acoustic text synchronized even when its pane is hidden.
  if(analysisPane!=='tone')renderAcoustic();
}
async function start(internalRhythm=false){
  if(!canStartMic(internalRhythm===true))return;
  const job={rhythm:internalRhythm===true,stream:null,stopping:false,aecRequested:duplexEnabled&&aecSelected&&internalRhythm!==true,aecActual:null};micJob=job;syncReferenceControls();describeReferenceAvailability();
  setText('state','起動中');showStatus('マイクの起動・許可を待っています。');
  try{
    if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw Error('マイク利用にはHTTPSのWebページが必要です。');
    const group=acquireAudio(job,'mic'),c=group.c;await group.ready;
    if(micJob!==job||job.stopping)return;
    const received=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:job.aecRequested,noiseSuppression:false,autoGainControl:false,channelCount:1},video:false});
    if(micJob!==job||job.stopping||document.hidden){received.getTracks().forEach(t=>t.stop());if(micJob===job)await stop();return;}
    job.stream=received;stream=received;ctx=c;
    if(c.state!=='running')await audioTimeout(c.resume());
    if(micJob!==job||job.stopping)return;
    if(c.state!=='running')throw Error('音声処理が中断されています。');
    received.getAudioTracks().forEach(t=>t.addEventListener?.('ended',()=>{if(micJob===job)void stop();}));
    an=ctx.createAnalyser();an.fftSize=8192;an.smoothingTimeConstant=.12;
    source=ctx.createMediaStreamSource(stream);source.connect(an);
    const bins=new Float32Array(an.frequencyBinCount),wave=new Float32Array(an.fftSize);
    lo=Infinity;hi=0;lastPaint=0;resetAnalysis();clearDetection();
    setText('min','—');setText('max','—');
    let actual={};try{actual=stream.getAudioTracks()[0].getSettings?.()||{};}catch{}
    job.aecActual=actual.echoCancellation??null;
    if(job.rhythm&&(job.aecActual===true||typeof job.aecActual==='string'))throw Error('AECが有効なためリズム測定を開始できません。');
    active=true;resetNoiseUi();syncReferenceControls();describeReferenceAvailability();
    setText('config',`サンプルレート ${ctx.sampleRate} Hz / FFT ${an.fftSize} / AGC: ${actual.autoGainControl??'不明'} / 雑音抑制: ${actual.noiseSuppression??'不明'} / エコー除去: ${actual.echoCancellation??'不明'}`);
    showStatus('音を入力してください。');
    function tick(t){
      if(!active||micJob!==job||job.stopping)return;
      raf=requestAnimationFrame(tick);
      advanceHistory(t);
      if(t-lastPaint<100)return;
      lastPaint=t;
      syncAudioUi();if(held)return;
      an.getFloatFrequencyData(bins);an.getFloatTimeDomainData(wave);
      let sum=0;for(const x of wave)sum+=x*x;
      const rms=20*Math.log10(Math.max(1e-9,Math.sqrt(sum/wave.length)));
      const [min,max]=$('range').value.split(',').map(Number);
      setText('level',rms.toFixed(1));
      setText('limit',Math.floor(Math.min(max,ctx.sampleRate/2-ctx.sampleRate/an.fftSize)));
      draw(bins,ctx.sampleRate,an.fftSize);
      collectSpectrogram(t,bins,ctx.sampleRate,an.fftSize);
      if(viewName==='analysis'&&analysisPane==='time')drawSpectrogram();
      if(noiseTrial){clearDetection(t);trackFrame(t,null);collectNoise(bins,rms);return;}
      const p=peakOf(bins,ctx.sampleRate,an.fftSize,min,max,{sensitivity,rms,ambient:ambientProfile,previousHz:previous});
      if(!p){clearDetection(t);trackFrame(t,null);return;}
      setAcoustic(acousticAnalysis(bins,ctx.sampleRate,an.fftSize,p,[min,max],ambientProfile),t);
      const ref=Number($('ref').value),note=noteOf(p.hz,ref);
      // Preserve existing capture keys and v1 JSON layout; confidence/calibration is session-only.
      current={hz:p.hz,peakDb:p.peakDb,...note,rmsDbfs:rms,referenceHz:ref,sampleRate:ctx.sampleRate,fftSize:an.fftSize,settings:actual,range:[min,max],measuredAt:new Date().toISOString(),method:'filtered spectral peak v2'};
      setText('note',note.name);
      setText('freq',p.hz.toFixed(1)+' Hz');
      setText('cent',(note.cents>=0?'+':'')+note.cents.toFixed(1)+' cent');
      updateTunerDisplay();
      const mixed=researchBlocked();setControlDisabled('capture',mixed);
      stable=previous&&Math.abs(1200*Math.log2(p.hz/previous))<35?stable+1:1;
      previous=p.hz;
      const quality=detectionConfidence(p,stable,sensitivity);
      showQuality(quality);
      setControlDisabled('hold',mixed);
      trackFrame(t,mixed?null:p.hz,quality.key);
      if(mixed){stable=0;previous=0;}
      if(!mixed&&stable>=3){
        lo=Math.min(lo,p.hz);hi=Math.max(hi,p.hz);
        setText('min',noteOf(lo,ref).name+' / '+lo.toFixed(0)+'Hz');
        setText('max',noteOf(hi,ref).name+' / '+hi.toFixed(0)+'Hz');
      }
    }
    if(!job.rhythm)raf=requestAnimationFrame(tick);
  }catch(e){if(micJob===job){await stop();showStatus('開始できません：'+e.message);}}
}
async function stop(){
  const job=micJob;if(!job||job.stopping)return;job.stopping=true;
  if(rhythm.phase==='running')void rhythmFinish('マイク測定が停止したため練習を終了しました。',false);
  active=false;cancelAnimationFrame(raf);
  setControlDisabled('stop',true);setControlDisabled('hold',true);setControlDisabled('capture',true);
  if(held)setHold(false);
  job.stream?.getTracks().forEach(t=>t.stop());
  try{source?.disconnect();an?.disconnect();}catch{}
  stream=ctx=an=source=null;
  await releaseAudio(job);if(micJob!==job)return;micJob=null;
  clearDetection();
  setControlDisabled('start',false);setControlDisabled('stop',true);setText('state','停止中');
  syncReferenceControls();describeReferenceAvailability();
  setText('level','—');
  cancelNoise(ambientProfile?'前回の測定値（次回マイク開始時に解除）':'マイク開始後に測定できます。');
  ambientProfile=null;
  showStatus('停止しました。');
}
// P-05 / P-15: do not replace the existing record key or version-1 backup format.
const recordLockName='whistle-lab-dev-records-write-v1',recordArchiveKey='whistle-lab-dev-recovery-v1';
let recordBusy=false,recordState=null,draftSaveAttempt=null;
function recordLockSupported(){return typeof navigator.locks?.request==='function'&&typeof AbortController==='function';}
function recordObject(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function positiveRecordNumber(v){return typeof v==='number'&&Number.isFinite(v)&&v>0;}
function validRecord(r){
  return recordObject(r)&&typeof r.id==='string'&&!!r.id.trim()&&typeof r.title==='string'&&typeof r.date==='string'&&
    (r.hz==null||positiveRecordNumber(r.hz))&&
    (r.referenceHz==null||positiveRecordNumber(r.referenceHz))&&
    (r.capture==null||recordObject(r.capture)&&Number.isFinite(r.capture.rmsDbfs));
}
// Canonical comparison ignores object-key ordering without modifying unknown fields.
function recordSignature(v){
  if(Array.isArray(v))return '['+v.map(recordSignature).join(',')+']';
  if(recordObject(v))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+recordSignature(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
function inspectRecordRaw(raw){
  if(raw===null)return {ok:true,raw,records:[],invalid:0,reason:''};
  let parsed;try{parsed=JSON.parse(raw);}catch{return {ok:false,raw,records:[],invalid:0,reason:'保存データを解析できません。'};}
  if(!Array.isArray(parsed))return {ok:false,raw,records:[],invalid:0,reason:'保存データの形式が異なります。'};
  const good=[],seen=new Set();let invalid=0;
  for(const r of parsed){
    if(!validRecord(r)||seen.has(r.id)){invalid++;continue;}
    seen.add(r.id);good.push(r);
  }
  return {ok:invalid===0,raw,records:good,invalid,reason:invalid?'異常または重複IDの記録が '+invalid+' 件見つかりました。':''};
}
function readRecordState(){
  try{return inspectRecordRaw(localStorage.getItem(key));}
  catch{return {ok:false,raw:null,records:[],invalid:0,reason:'ブラウザの保存領域を読み込めません。',unavailable:true};}
}
function recordArchiveExists(){try{return localStorage.getItem(recordArchiveKey)!==null;}catch{return false;}}
function render(){
  const out=$('entries');out.replaceChildren();$('count').textContent=records.length+'件';
  if(!records.length){out.textContent=recordState?.ok?'まだ研究記録はありません。':'表示可能な正常記録はありません。';return;}
  const label=v=>typeof v==='string'?v:'未記録';
  for(const r of [...records].reverse()){
    const el=document.createElement('article');el.className='entry';
    const title=document.createElement('strong');title.textContent=r.title;
    const meta=document.createElement('div');meta.className='muted';
    const dt=new Date(r.date),date=Number.isFinite(dt.getTime())?dt.toLocaleString('ja-JP'):'日付不明';
    meta.textContent=date+' / '+(positiveRecordNumber(r.hz)?r.hz.toFixed(1)+' Hz・'+noteOf(r.hz,positiveRecordNumber(r.referenceHz)?r.referenceHz:440).name:'周波数未記録');
    const text=document.createElement('p');text.textContent=['下顎：'+label(r.jaw)+' ／ 舌：'+label(r.tongue),positiveRecordNumber(r.distance)?'距離：'+r.distance+' cm':'',r.capture?'測定時入力：'+r.capture.rmsDbfs.toFixed(1)+' dBFS（未校正）':'',typeof r.memo==='string'?r.memo:''].filter(Boolean).join('\n');
    el.append(title,meta,text);out.append(el);
  }
}
function syncRecordProtection(){
  const supported=recordLockSupported(),healthy=!!recordState?.ok,protectedMode=!healthy||!supported;
  const reason=(!healthy?(recordState?.reason||'保存データを確認できません。'):'')+(!supported?' この環境では安全な同時保存制御に対応していないため更新できません。':'');
  const health=$('dataHealth');health.dataset.protected=protectedMode?'yes':'no';
  health.textContent=protectedMode?'保存データ：保護モード':recordBusy?'保存処理中…':'保存データ：正常';
  $('dataProtectionPanel').hidden=!protectedMode;
  $('dataProtectionReason').textContent=reason+(!healthy?' 表示可能な正常記録：'+records.length+'件。':'');
  for(const id of ['recordFormHealth','recordsHealth','recordBackupHealth']){
    $(id).hidden=!protectedMode;$(id).textContent=protectedMode?reason+' 詳細は設定 → データ管理を確認してください。':'';
  }
  $('saveRecord').disabled=protectedMode||recordBusy;
  $('importButton').disabled=protectedMode||recordBusy;
  $('export').disabled=!healthy||recordBusy;
  $('exportRaw').hidden=healthy||recordState?.raw===null;
  $('exportRaw').disabled=recordBusy||healthy||recordState?.raw===null;
  $('recoverRecords').hidden=healthy||recordState?.raw===null;
  $('recoverRecords').disabled=recordBusy||healthy||!supported||recordState?.raw===null;
  $('exportRecoveryArchive').hidden=!recordArchiveExists();
  $('exportRecoveryArchive').disabled=recordBusy;
}
function refreshRecords(){
  recordState=readRecordState();records=recordState.records;
  // Presentation failure must not be recorded as storage success or failure.
  try{render();}catch(e){$('recordsStatus').textContent='記録の表示に失敗しました。元データは変更していません。';}
  syncRecordProtection();return recordState;
}
function requireHealthyRecords(){
  const state=refreshRecords();if(!state.ok)throw Error('保護モード：元データは変更していません。');
  return state;
}
function writeRecordState(next,expectedRaw){
  if(localStorage.getItem(key)!==expectedRaw)throw Error('別のタブで記録が変更されました。再度お試しください。');
  const raw=JSON.stringify(next);
  try{localStorage.setItem(key,raw);}catch{throw Error('保存できません。保存容量・ブラウザ設定を確認してください。');}
  if(localStorage.getItem(key)!==raw)throw Error('保存結果を確認できません。記録一覧を確認してください。');
}
async function runRecordWrite(task,action){
  if(recordBusy)return null;
  if(!recordLockSupported()){refreshRecords();$('saveStatus').textContent='安全な保存制御に非対応のため更新しませんでした。';return null;}
  recordBusy=true;syncRecordProtection();
  const controller=new AbortController();let timer=setTimeout(()=>controller.abort(),4000);
  try{
    return await navigator.locks.request(recordLockName,{mode:'exclusive',signal:controller.signal},lock=>{
      clearTimeout(timer);timer=null;
      if(!lock)throw Error('保存の順番を確保できませんでした。');
      return task(); // synchronous read/merge/write while the lock is held
    });
  }catch(e){
    const msg=action+'失敗：'+(e?.name==='AbortError'?'保存待ちが長いため中止しました。再度お試しください。':e?.message||'ブラウザの保存機能を確認してください。');
    $('saveStatus').textContent=msg;if(action==='復旧')$('recoveryStatus').textContent=msg;return null;
  }finally{
    if(timer!==null)clearTimeout(timer);recordBusy=false;refreshRecords();
  }
}
function mergeRecordList(base,incoming){
  const next=[...base],ids=new Map(base.map(r=>[r.id,r]));let added=0,duplicates=0,conflicts=0;
  for(const r of incoming){
    if(!validRecord(r))throw Error('記録の形式が違います。');
    if(ids.has(r.id)){if(recordSignature(ids.get(r.id))===recordSignature(r))duplicates++;else conflicts++;continue;}
    ids.set(r.id,r);next.push(r);added++;
  }
  return {next,added,duplicates,conflicts};
}
function draftSnapshot(){
  return {title:$('title').value,manual:$('manual').value,distance:$('distance').value,jaw:$('jaw').value,tongue:$('tongue').value,memo:$('memo').value,capture,ref:$('ref').value};
}
refreshRecords();
window.addEventListener('storage',e=>{if(e.key===key||e.key===recordArchiveKey||e.key===null)refreshRecords();});
window.addEventListener('focus',refreshRecords);
document.addEventListener?.('visibilitychange',()=>{if(!document.hidden)refreshRecords();});
$('start').onclick=start;$('stop').onclick=stop;
$('capture').onclick=()=>{if(!active||!current||researchBlocked())return;const nextCapture={...current};if((capture||$('manual').value.trim())&&!window.confirm('未保存の周波数・測定値を新しい測定値に置き換えますか？'))return;capture=nextCapture;$('manual').value=capture.hz.toFixed(1);$('captured').textContent='測定値添付：'+capture.name+' / '+capture.hz.toFixed(1)+' Hz';openChildView('experiment');};
$('clearCapture').onclick=()=>{capture=null;$('captured').textContent='マイク測定値の添付なし';};
$('manual').addEventListener('input',()=>{if(capture){capture=null;$('captured').textContent='手動編集のため測定値の添付を解除しました。';}});
$('form').onsubmit=async e=>{
  e.preventDefault();if(recordBusy)return;
  const draft=draftSnapshot(),signature=recordSignature(draft);if(!draft.title.trim())return;
  if(!draftSaveAttempt||draftSaveAttempt.signature!==signature){
    const r={id:crypto.randomUUID?.()||Date.now()+'-'+Math.random(),date:new Date().toISOString(),title:draft.title.trim(),hz:draft.capture?.hz||Number(draft.manual)||null,referenceHz:draft.capture?.referenceHz||Number(draft.ref),distance:Number(draft.distance)||null,jaw:draft.jaw,tongue:draft.tongue,memo:draft.memo,capture:draft.capture};
    draftSaveAttempt={signature,r};
  }
  const attempt=draftSaveAttempt;
  const result=await runRecordWrite(()=>{
    const state=requireHealthyRecords(),merged=mergeRecordList(state.records,[attempt.r]);
    if(merged.conflicts)throw Error('同一IDの異なる記録を検出しました。既存記録と入力内容を保持しました。');
    if(merged.added)writeRecordState(merged.next,state.raw);return merged;
  },'保存');
  if(!result)return;draftSaveAttempt=null;
  if(recordSignature(draftSnapshot())===signature){$('title').value='';$('manual').value='';$('memo').value='';$('clearCapture').click();$('saveStatus').textContent='保存しました。';}
  else $('saveStatus').textContent='保存しました。入力中の新しい内容は保持しました。';
};
// D-002 preserved: distinguish backups with identical timestamp.
let lastBackupStamp='',backupSequence=0;
function backupFilename(now=new Date()){
  const pad=(n,width=2)=>String(n).padStart(width,'0');
  const stamp=now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())+'_'+pad(now.getHours())+'-'+pad(now.getMinutes())+'-'+pad(now.getSeconds())+'_'+pad(now.getMilliseconds(),3);
  if(stamp===lastBackupStamp)backupSequence++;else{lastBackupStamp=stamp;backupSequence=0;}
  return 'whistle-lab-dev-'+stamp+(backupSequence?'-'+backupSequence:'')+'.json';
}
function downloadRecordData(data,name,type){
  const blob=new Blob([data],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;
  try{a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),30000);}
}
$('export').onclick=()=>{
  if(recordBusy)return;try{const state=requireHealthyRecords();downloadRecordData(JSON.stringify({app:'Whistle Lab DEV',version:1,records:state.records},null,2),backupFilename(),'application/json');$('saveStatus').textContent='バックアップの書き出しを開始しました。';}
  catch(e){$('saveStatus').textContent='バックアップ失敗：'+e.message;}
};
$('importButton').onclick=()=>$('importFile').click();
$('importFile').onchange=async e=>{
  try{
    const file=e.target.files[0];if(!file)return;if(recordBusy)throw Error('別の保存処理が進行中です。完了後に再度お試しください。');
    const data=JSON.parse(await file.text());
    if(data?.app!=='Whistle Lab DEV'||data.version!==1||!Array.isArray(data.records)||!data.records.every(validRecord))throw Error('形式が違います。');
    const result=await runRecordWrite(()=>{
      const state=requireHealthyRecords(),merged=mergeRecordList(state.records,data.records);
      if(merged.added)writeRecordState(merged.next,state.raw);return merged;
    },'復元');
    if(!result&&recordBusy)throw Error('別の保存処理が進行中です。完了後に再度お試しください。');
    if(result)$('saveStatus').textContent='復元しました：'+result.added+'件追加、'+result.duplicates+'件重複、'+result.conflicts+'件競合（既存記録を保持）。';
  }catch(e){$('saveStatus').textContent='復元失敗：'+e.message;}
  finally{$('importFile').value='';}
};
$('exportRaw').onclick=()=>{
  const state=refreshRecords();if(recordBusy||state.ok||state.raw===null)return;
  try{downloadRecordData(state.raw,backupFilename().replace('.json','-protected-raw.txt'),'text/plain;charset=utf-8');$('recoveryStatus').textContent='元データの書き出しを開始しました。';}
  catch(e){$('recoveryStatus').textContent='書き出し失敗：'+e.message;}
};
$('exportRecoveryArchive').onclick=()=>{
  try{const raw=localStorage.getItem(recordArchiveKey);if(raw===null)return;downloadRecordData(raw,backupFilename().replace('.json','-recovery-archive.json'),'application/json');$('recoveryStatus').textContent='保全済み原本の書き出しを開始しました。';$('dataHealth').textContent='保全済み原本の書き出しを開始しました。';}
  catch(e){$('dataHealth').textContent='原本書き出し失敗：'+e.message;}
};
$('recoverRecords').onclick=async()=>{
  if(recordBusy)return;
  const initial=refreshRecords();if(initial.ok||initial.raw===null||!recordLockSupported())return;
  const question='異常な元データを別領域へ原文のまま保全し、読み取れた正常記録 '+initial.records.length+' 件で復旧します。'+(initial.records.length===0?'正常記録を読み取れないため、新しい記録一覧は空になります。':'')+'\n保全に失敗した場合は元データを変更しません。復旧しますか？';
  if(!window.confirm(question))return;
  const result=await runRecordWrite(()=>{
    const fresh=readRecordState();if(fresh.ok||fresh.raw===null||fresh.raw!==initial.raw)throw Error('元データが変更されました。再確認してください。');
    const existing=localStorage.getItem(recordArchiveKey);
    let archive=existing===null?{app:'Whistle Lab DEV Recovery Archive',version:1,originals:[]}:JSON.parse(existing);
    if(archive?.app!=='Whistle Lab DEV Recovery Archive'||archive.version!==1||!Array.isArray(archive.originals)||!archive.originals.every(x=>recordObject(x)&&typeof x.raw==='string'&&typeof x.savedAt==='string'))throw Error('保全領域に異常があります。既存の原本は変更しません。');
    if(!archive.originals.some(x=>x.raw===fresh.raw))archive.originals.push({savedAt:new Date().toISOString(),raw:fresh.raw});
    const preserved=JSON.stringify(archive);
    try{localStorage.setItem(recordArchiveKey,preserved);}catch{throw Error('元データを保全できません。先に原本を書き出してください。');}
    if(localStorage.getItem(recordArchiveKey)!==preserved)throw Error('元データの保全を確認できません。');
    writeRecordState(fresh.records,fresh.raw);return {count:fresh.records.length};
  },'復旧');
  if(result){$('saveStatus').textContent='元データを保全し、正常記録 '+result.count+' 件を復旧しました。';$('dataHealth').textContent='保存データ：正常（原本保全済み）';$('recoveryStatus').textContent=$('saveStatus').textContent;}
};
window.addEventListener('pagehide',()=>{flushVolumeProfiles();void stopAllAudio();});$('duplexMode').addEventListener('change',setDuplexMode);$('aecMode').addEventListener('change',selectAecMode);
// A reported route change is a conservative stop, not a guess about which device is selected.
navigator.mediaDevices?.addEventListener?.('devicechange',()=>{if(active||audioOutputBusy()){void stopAllAudio('音声機器の変更を検知したため停止しました。再開始してください。');}});

// Sensitivity and ambient calibration are session settings, not research storage.
$('sensitivity').addEventListener('input',()=>{
  sensitivity=clampSensitivity($('sensitivity').value);
  setText('sensitivityValue',sensitivity+'%');
  stable=0;previous=0;
  if(!noiseTrial&&!held)clearDetection();
});
$('noiseStart').addEventListener('click',toggleNoise);
$('noiseReset').addEventListener('click',()=>{if(!active||noiseTrial||held)return;resetNoiseUi();clearDetection();setText('noiseStatus','雑音補正を解除しました。必要に応じて再測定してください。');});
resetNoiseUi();
showQuality(detectionConfidence(null,0,sensitivity));
$('hold').addEventListener('click',()=>setHold(!held));
$('spectrumRange').addEventListener('change',()=>redrawAnalysis());
for(const id of ['specSeconds','specLimit'])$(id).addEventListener('change',drawSpectrogram);
for(const id of ['historySeconds','historyFps'])$(id).addEventListener('change',updateHistoryControls);
for(const id of ['historySmooth','historyWidth'])$(id).addEventListener('input',updateHistoryControls);
for(const id of ['ref','range'])$(id).addEventListener('change',()=>{if(!held){clearDetection();renderSessionStats();refreshTargetSettings(true);}});
window.addEventListener('resize',()=>{if(viewName==='analysis')redrawAnalysis();});

// STEP 8-4-B-01: presentation/navigation only.
const viewLabels={measure:'リアルタイム測定',analysis:'音響分析',training:'練習',settings:'設定',data:'データ管理',experiment:'新規研究記録',records:'保存済み研究記録',backup:'バックアップ・復元'};
const primaryViews=new Set(['measure','analysis','training','settings']);
let viewName='measure',primaryView='measure',viewTrail=[];
// E-003: four internal views, preserving the same session and analysis settings.
const analysisPanes={frequency:'Frequency',pitch:'Pitch',tone:'Tone',time:'Time'};
let analysisPane='frequency';
function openAnalysisPane(name){
  if(!Object.prototype.hasOwnProperty.call(analysisPanes,name))return;
  analysisPane=name;
  for(const [key,suffix] of Object.entries(analysisPanes)){
    $('analysisPane'+suffix).hidden=key!==name;
    $('analysisSwitch'+suffix).setAttribute('aria-pressed',String(key===name));
  }
  if(viewName==='analysis'){
    historyView.lastDraw=-Infinity;
    window.scrollTo({top:0,behavior:'auto'});
    redrawAnalysis();
  }
}
for(const [name,suffix] of Object.entries(analysisPanes)){
  $('analysisSwitch'+suffix).addEventListener('click',()=>openAnalysisPane(name));
}

// T-1: session-only practice clock. No audio, microphone, or research storage dependency.
const practicePresets=[10,30,60,180,300,600];
const practiceClock={mode:'timer',phase:'idle',duration:60000,elapsed:0,base:0,startedAt:0,token:0,laps:[]};
const practiceLocked=()=>practiceClock.phase==='running'||practiceClock.phase==='paused';
function practiceDuration(){
  const value=Number($('practiceSeconds').value);
  return Number.isInteger(value)&&value>=1&&value<=86400?value*1000:null;
}
function practiceElapsed(now=Date.now()){
  const c=practiceClock;
  if(c.phase==='running')c.elapsed=Math.max(c.elapsed,c.base+Math.max(0,now-c.startedAt));
  if(c.mode==='timer'&&c.duration!==null)c.elapsed=Math.min(c.elapsed,c.duration);
  return c.elapsed;
}
function practiceFormat(ms,hundredths=false){
  const total=hundredths?Math.floor(Math.max(0,ms)/1000):Math.ceil(Math.max(0,ms)/1000);
  const h=String(Math.floor(total/3600)).padStart(2,'0'),m=String(Math.floor(total%3600/60)).padStart(2,'0'),sec=String(total%60).padStart(2,'0');
  return h+':'+m+':'+sec+(hundredths?'.'+String(Math.floor(Math.max(0,ms)%1000/10)).padStart(2,'0'):'');
}
function practiceRenderLaps(){
  const out=$('practiceLaps'),laps=practiceClock.laps;
  out.replaceChildren();
  setText('practiceLapCount',laps.length+'件');
  if(!laps.length){const p=document.createElement('p');p.textContent='まだラップはありません。';p.setAttribute('class','muted');out.append(p);return;}
  for(let i=laps.length-1;i>=0;i--){
    const row=document.createElement('div'),label=document.createElement('span'),split=document.createElement('b'),total=document.createElement('small');
    row.setAttribute('class','practice-lap-row');
    label.textContent='Lap '+(i+1);split.textContent=practiceFormat(laps[i]-(i?laps[i-1]:0),true);total.textContent='累計 '+practiceFormat(laps[i],true);
    row.append(label,split,total);out.append(row);
  }
}
function practiceDisabled(id,value){const el=$(id);if(el.disabled!==value)el.disabled=value;}
function practiceHidden(id,value){const el=$(id);if(el.hidden!==value)el.hidden=value;}
function practicePressed(id,value){const el=$(id),text=String(value);if(el.getAttribute?.('aria-pressed')!==text)el.setAttribute('aria-pressed',text);}
function renderPracticeClock(now=Date.now()){
  const c=practiceClock,elapsed=practiceElapsed(now);
  if(c.mode==='timer'&&c.phase==='running'&&c.duration!==null&&elapsed>=c.duration){c.phase='finished';c.token++;}
  const timer=c.mode==='timer',locked=practiceLocked();
  const time=timer?(c.duration===null?'—':practiceFormat(c.duration-elapsed)):practiceFormat(elapsed,true);
  const phaseText=({idle:'停止中',running:'計測中',paused:'一時停止中',stopped:'終了',finished:'タイマー終了'})[c.phase];
  const status=timer&&c.duration===null?'1〜86,400秒の整数を入力してください。':phaseText;
  setText('practiceTimeLabel',timer?'残り時間':'経過時間');
  setText('practiceTime',time);setText('practiceState',status);
  if($('practiceDisplay').dataset.phase!==c.phase)$('practiceDisplay').dataset.phase=c.phase;
  for(const [id,selected] of [['practiceTimerMode',timer],['practiceStopwatchMode',!timer]]){
    practicePressed(id,selected);practiceDisabled(id,locked);
  }
  practiceHidden('practiceTimerSettings',!timer);practiceHidden('practiceLapArea',timer);
  practiceDisabled('practiceSeconds',locked);
  for(const sec of practicePresets){
    practiceDisabled('practicePreset'+sec,locked);practicePressed('practicePreset'+sec,c.duration===sec*1000);
  }
  practiceDisabled('practiceStart',c.phase==='running'||(timer&&c.duration===null));
  setText('practiceStart',c.phase==='paused'?'再開':'開始');
  practiceDisabled('practicePause',c.phase!=='running');
  practiceDisabled('practiceStop',!locked);
  practiceDisabled('practiceReset',false);
  practiceDisabled('practiceLap',timer||c.phase!=='running'||c.laps.length>=200);
  renderPracticeMini();
  setText('practiceMiniState',(timer?'タイマー':'ストップウォッチ')+'・'+phaseText);
  setText('practiceMiniTime',time);
}
function practiceSchedule(token){
  setTimeout(()=>{
    const c=practiceClock;if(token!==c.token||c.phase!=='running')return;
    renderPracticeClock();
    if(token===c.token&&c.phase==='running')practiceSchedule(token);
  },practiceClock.mode==='timer'?100:50);
}
function practiceClear(){
  const c=practiceClock;c.token++;c.phase='idle';c.elapsed=0;c.base=0;c.startedAt=0;c.laps=[];
  c.duration=practiceDuration();practiceRenderLaps();renderPracticeClock();
}
function practiceSelectMode(mode){
  if(practiceLocked()||mode===practiceClock.mode)return;
  practiceClock.mode=mode;practiceClear();
}
function practiceConfigure(){
  if(practiceLocked())return;
  practiceClear();
}
function practiceStart(){
  const c=practiceClock;if(c.phase==='running'||(c.mode==='timer'&&c.duration===null))return;
  if(c.phase!=='paused'){c.elapsed=0;c.laps=[];practiceRenderLaps();}
  c.base=c.elapsed;c.startedAt=Date.now();c.phase='running';const token=++c.token;
  renderPracticeClock();practiceSchedule(token);
}
function practicePause(){
  const c=practiceClock;if(c.phase!=='running')return;
  renderPracticeClock();if(c.phase!=='running')return;
  c.phase='paused';c.token++;renderPracticeClock();
}
function practiceStop(){
  const c=practiceClock;if(!practiceLocked())return;
  renderPracticeClock();if(!practiceLocked())return;
  c.phase='stopped';c.token++;renderPracticeClock();
}
function practiceLap(){
  const c=practiceClock;if(c.mode!=='stopwatch'||c.phase!=='running'||c.laps.length>=200)return;
  c.laps.push(practiceElapsed());practiceRenderLaps();renderPracticeClock();
}
function openPracticeTools(tool=practiceTool){
  openView('training');
  selectPracticeTool(typeof tool==='string'?tool:practiceTool);
  renderPracticeClock();
}
$('practiceMiniOpen').addEventListener('click',()=>openPracticeTools(practiceClock.phase==='idle'?'metro':metro.phase==='idle'?'clock':practiceTool));
$('practiceTimerMode').addEventListener('click',()=>practiceSelectMode('timer'));
$('practiceStopwatchMode').addEventListener('click',()=>practiceSelectMode('stopwatch'));
for(const sec of practicePresets)$('practicePreset'+sec).addEventListener('click',()=>{if(!practiceLocked()){$('practiceSeconds').value=String(sec);practiceConfigure();}});
$('practiceSeconds').addEventListener('input',practiceConfigure);
$('practiceStart').addEventListener('click',practiceStart);
$('practicePause').addEventListener('click',practicePause);
$('practiceStop').addEventListener('click',practiceStop);
$('practiceReset').addEventListener('click',practiceClear);
$('practiceLap').addEventListener('click',practiceLap);
window.addEventListener('pageshow',()=>renderPracticeClock());
document.addEventListener?.('visibilitychange',()=>{if(!document.hidden)renderPracticeClock();});
practiceRenderLaps();

// R-1: separate clock and bounded audio scheduling; no microphone or storage changes.
function renderPracticeMini(){
  const clockVisible=practiceClock.phase!=='idle',metroVisible=metro.phase!=='idle';
  const show=(clockVisible||metroVisible)&&$('view-training').hidden;
  practiceHidden('practiceMini',!show);
  practiceHidden('practiceMiniClockInfo',!clockVisible);
  practiceHidden('practiceMiniMetroInfo',!metroVisible);
  if($('appShell').dataset.practiceBar!==(show?'yes':'no'))$('appShell').dataset.practiceBar=show?'yes':'no';
}
function selectPracticeTool(tool){
  if(practiceTool==='rhythm'&&tool!=='rhythm'&&rhythmBusy())void rhythmFinish('練習画面を離れたため終了しました。');
  practiceTool=['metro','rhythm'].includes(tool)?tool:'clock';
  practiceHidden('practiceClockPanel',practiceTool!=='clock');practiceHidden('practiceMetroPanel',practiceTool!=='metro');
  practicePressed('practiceClockTool',practiceTool==='clock');practicePressed('practiceMetroTool',practiceTool==='metro');
  practiceHidden('practiceRhythmPanel',practiceTool!=='rhythm');practicePressed('practiceRhythmTool',practiceTool==='rhythm');
  if(practiceTool==='rhythm'){rhythmShowConfig();rhythmDraw();}
}
function metroRead(){
  const bpm=Number($('metroBpm').value),beats=Number($('metroBeats').value),unit=Number($('metroUnit').value),sub=Number($('metroSub').value),sound=$('metroSound').value;
  if(!Number.isInteger(bpm)||bpm<20||bpm>300||!Number.isInteger(beats)||beats<1||beats>12||![2,4,8].includes(unit)||![1,2,3,4].includes(sub)||!['click','wood','beep','clear','visual'].includes(sound))return null;
  const v=Number($('metroVolume').value),volume=Number.isFinite(v)?Math.max(0,Math.min(100,v)):0;
  return {bpm,beats,unit,sub,sound,volume,step:60/bpm/sub,accents:metro.accents.slice(0,beats)};
}
function metroAudioBlocked(){return !canStartOutput();}
function metroSyncControls(){
  const busy=metro.phase!=='idle',cfg=metroRead(),visual=$('metroSound').value==='visual';
  for(const id of ['metroBpm','metroSlider','metroMinus1','metroMinus5','metroPlus1','metroPlus5','metroTap','metroBeats','metroUnit','metroSub','metroSound'])practiceDisabled(id,busy);
  practiceDisabled('metroVolume',rhythmBusy()||audioUnavailable()||busy&&(!metroAudioJob||metro.phase!=='running'||metroAudioJob.finishing));
  syncMetroCorrection();
  for(let i=1;i<=12;i++)practiceDisabled('metroBeat'+i,busy);
  practiceDisabled('metroStart',busy||!cfg||rhythmBusy()||(!visual&&metroAudioBlocked()));
  rhythmSyncControls();
  practiceDisabled('metroStop',metro.phase==='idle'||metro.phase==='stopping');
  if(!busy){
    const message=!cfg?'BPMは20〜300の整数で入力してください。':!visual&&metroAudioBlocked()?'音声版を開始できません。測定・音声設定を確認してください。':visual?'視覚のみ：マイク測定と同時使用できます。':duplexEnabled?'音声版：マイク測定と同時使用できます。':'音声版：マイク・基準音とは同時使用できません。';
    setText('metroStatus',message);
  }
}
function metroRenderConfig(){
  const cfg=metroRead(),beats=Number($('metroBeats').value);
  setText('metroSignature',beats+'/'+$('metroUnit').value);
  setText('metroBeatLength',cfg?'1拍 '+(60000/cfg.bpm).toFixed(1)+' ms':'—');
  setText('metroVolumeValue',$('metroVolume').value+'%');
  for(let i=1;i<=12;i++){
    const el=$('metroBeat'+i),accent=metro.accents[i-1];
    practiceHidden('metroBeat'+i,i>beats);
    if(el.dataset.accent!==String(accent))el.dataset.accent=String(accent);
    setText('metroBeat'+i,i+' '+['無音','弱','強'][accent]);
    el.setAttribute('aria-label','第'+i+'拍 '+['無音','弱拍','強拍'][accent]);
  }
  metroSyncControls();
}
function metroSetBpm(value){
  if(metro.phase!=='idle')return;
  const n=Math.max(20,Math.min(300,Math.round(value)));
  $('metroBpm').value=String(n);$('metroSlider').value=String(n);metroRenderConfig();
}
function metroTap(){
  if(metro.phase!=='idle')return;
  const now=Date.now(),last=metro.taps.at(-1);
  if(last!==undefined&&(now-last>3500||now<=last))metro.taps=[];
  if(metro.taps.length&&now-metro.taps.at(-1)<150)return;
  metro.taps.push(now);if(metro.taps.length>5)metro.taps.shift();
  if(metro.taps.length>=2)metroSetBpm(60000*(metro.taps.length-1)/(now-metro.taps[0]));
  setText('metroStatus',metro.taps.length<2?'もう一度タップしてください。':'タップからBPMを設定しました。');
}
function metroRenderBeat(index){
  if(index===metro.index)return;
  metro.index=index;
  const cfg=metro.config,valid=cfg&&index>=0;
  const beat=valid?Math.floor(index/cfg.sub)%cfg.beats+1:0;
  const part=valid?index%cfg.sub+1:0;
  for(let i=1;i<=12;i++){
    const el=$('metroBeat'+i),v=i===beat?'yes':'no';
    if(el.dataset.current!==v)el.dataset.current=v;
  }
  setText('metroPosition',valid?'拍 '+beat+'/'+cfg.beats+' ・ 分割 '+part+'/'+cfg.sub:metro.phase==='starting'||metro.phase==='running'?'準備中':'停止中');
  setText('metroMiniBeat',valid?cfg.bpm+' BPM · '+beat+'/'+cfg.beats:'—');
  setText('metroMiniState','メトロノーム'+(cfg?.sound==='visual'?'・視覚':''));
}
function metroPulse(elapsed){
  const cfg=metro.config,period=cfg?60/cfg.bpm:1;
  const lit=metro.phase==='running'&&elapsed>=0&&elapsed%period<Math.min(.08,period/3);
  for(const id of ['metroPosition','metroMiniState']){
    const el=$(id),v=lit?'yes':'no';if(el.dataset.pulse!==v)el.dataset.pulse=v;
  }
}
function metroClickFrequency(cfg,index){
  const part=index%cfg.sub,beat=Math.floor(index/cfg.sub)%cfg.beats,strong=part===0&&cfg.accents[beat]===2;
  return cfg.sound==='clear'?(strong?2100:part===0?1450:950):cfg.sound==='wood'?(strong?1250:780):cfg.sound==='beep'?(strong?1100:740):(strong?1800:1050);
}
function metroClick(job,index,time){
  const cfg=job.config,beat=Math.floor(index/cfg.sub)%cfg.beats,part=index%cfg.sub,accent=cfg.accents[beat];
  if(!accent)return; // Keep muted clicks scheduled so restoring volume does not reset beat phase.
  const strong=part===0&&accent===2;
  const gainLevel=strong?1:part===0?.65:.4;
  const audio=job.audio,osc=audio.createOscillator(),gain=audio.createGain(),clear=cfg.sound==='clear';
  const duration=clear?Math.min(.040,cfg.step*.7):cfg.sound==='wood'?.027:cfg.sound==='beep'?.038:.025;
  const node={osc,gain};job.nodes.add(node);
  osc.type=clear||cfg.sound==='wood'?'triangle':'sine';
  const freq=metroClickFrequency(cfg,index);
  osc.frequency.setValueAtTime(freq,time);
  gain.gain.setValueAtTime(0,time);gain.gain.linearRampToValueAtTime(gainLevel,time+.002);
  if(clear)gain.gain.linearRampToValueAtTime(gainLevel*.78,time+duration*.32);
  gain.gain.linearRampToValueAtTime(0,time+duration);
  osc.connect(gain);gain.connect(job.volumeBus);
  osc.onended=()=>{job.nodes.delete(node);try{osc.disconnect();gain.disconnect();}catch{}};
  osc.start(time);osc.stop(time+duration);
}
function metroPump(job){
  if(metroAudioJob!==job||metro.phase!=='running')return;
  try{
    if(job.audio.state!=='running'){void metroStop('音声出力が中断されました。再開してください。');return;}
    const now=job.audio.currentTime,step=job.config.step;
    // Schedule from the absolute phase, not accumulated setTimeout delays.
    if(job.origin+job.next*step<now+.004)job.next=Math.max(job.next,Math.ceil((now+.004-job.origin)/step));
    let scheduled=0;
    while(job.origin+job.next*step<=now+.12&&scheduled<16){metroClick(job,job.next,job.origin+job.next*step);job.next++;scheduled++;}
    metroRenderBeat(Math.max(-1,Math.floor((now-job.origin)/step+1e-8)));metroPulse(now-job.origin);
    setTimeout(()=>metroPump(job),25);
  }catch(e){void metroStop('音声クリックを停止しました：'+e.message);}
}
function metroVisualTick(token){
  if(token!==metro.token||metro.phase!=='running'||metro.config.sound!=='visual')return;
  const index=Math.max(metro.index,Math.floor((Date.now()-metro.origin)/(metro.config.step*1000)));
  metroRenderBeat(index);metroPulse((Date.now()-metro.origin)/1000);setTimeout(()=>metroVisualTick(token),25);
}
async function metroStart(){
  const cfg=metroRead();if(metro.phase!=='idle'||!cfg||rhythmBusy())return;
  if(cfg.sound!=='visual'&&metroAudioBlocked())return;
  metro.config=cfg;metro.token++;metro.index=-2;
  if(cfg.sound==='visual'){
    metro.phase='running';metro.origin=Date.now();metroSyncControls();renderPracticeMini();
    setText('metroStatus','視覚メトロノーム動作中。');metroVisualTick(metro.token);return;
  }
  const job={audio:null,volumeBus:null,volumeRamp:null,origin:0,next:0,config:cfg,nodes:new Set(),finishing:false};
  metroAudioJob=job;metro.phase='starting';if(active&&!held){clearDetection();breakRun();renderSessionStats();}syncReferenceControls();describeReferenceAvailability();
  metroRenderBeat(-1);renderPracticeMini();setText('metroStatus','音声クリックを準備しています。');
  setTimeout(()=>{if(metroAudioJob===job&&metro.phase==='starting')void metroStop('音声出力の準備がタイムアウトしました。');},5000);
  try{
    const group=acquireAudio(job,'metro');job.audio=group.c;await group.ready;
    if(metroAudioJob!==job||job.finishing)return;
    if(job.audio.state!=='running')throw Error('音声出力を開始できません。');
    initVolumeBus(job,metroEffectiveLevel(job.config.volume));job.origin=job.audio.currentTime+.06;metro.phase='running';
    metroSyncControls();setText('metroStatus',cfg.volume===0?'音声メトロノーム動作中（無音設定）。':'音声メトロノーム動作中。');metroPump(job);
  }catch(e){if(metroAudioJob===job&&!job.finishing)await metroStop('開始できません：'+e.message);}
}
async function metroStop(message='停止しました。'){
  if(metro.phase==='idle'||metro.phase==='stopping')return;
  metro.token++;const job=metroAudioJob;metro.phase='stopping';flushVolumeProfiles();metroSyncControls();
  if(job){
    job.finishing=true;
    for(const node of job.nodes){try{node.osc.onended=null;node.osc.stop();}catch{}try{node.osc.disconnect();node.gain.disconnect();}catch{}}
    job.nodes.clear();try{job.volumeBus?.disconnect();}catch{}
    await releaseAudio(job);if(metroAudioJob!==job)return;metroAudioJob=null;markOutputEnd();
  }
  metro.phase='idle';metro.index=-2;metroRenderBeat(-1);metroPulse(-1);syncReferenceControls();describeReferenceAvailability();renderPracticeMini();
  setText('metroStatus',typeof message==='string'?message:'停止しました。');
}
$('practiceClockTool').addEventListener('click',()=>selectPracticeTool('clock'));
$('practiceMetroTool').addEventListener('click',()=>selectPracticeTool('metro'));
for(const [id,delta] of [['metroMinus5',-5],['metroMinus1',-1],['metroPlus1',1],['metroPlus5',5]])$(id).addEventListener('click',()=>{const n=Number($('metroBpm').value);metroSetBpm((Number.isFinite(n)&&n>=20&&n<=300?n:120)+delta);});
$('metroBpm').addEventListener('input',()=>{const cfg=metroRead();if(cfg)$('metroSlider').value=String(cfg.bpm);metroRenderConfig();});
$('metroSlider').addEventListener('input',()=>metroSetBpm(Number($('metroSlider').value)));
$('metroTap').addEventListener('click',metroTap);
for(const id of ['metroBeats','metroUnit','metroSub','metroSound'])$(id).addEventListener('change',metroRenderConfig);
$('metroVolume').addEventListener('input',()=>{saveVolume('Metro','metroVolume');metroRenderConfig();});$('metroVolume').addEventListener('change',flushVolumeProfiles);
$('metroCorrection').addEventListener('input',saveMetroCorrection);$('metroCorrection').addEventListener('change',flushVolumeProfiles);
for(let i=1;i<=12;i++)$('metroBeat'+i).addEventListener('click',()=>{if(metro.phase==='idle'){metro.accents[i-1]=(metro.accents[i-1]+2)%3;metroRenderConfig();}});
$('metroStart').addEventListener('click',metroStart);
$('metroStop').addEventListener('click',()=>metroStop());
document.addEventListener?.('visibilitychange',()=>{if(!document.hidden)return;flushVolumeProfiles();if(duplexEnabled)void stopAllAudio();else{if(rhythmBusy())void rhythmFinish('画面を離れたため練習を終了しました。');if(metroAudioJob)void metroStop('画面を離れたため音声クリックを停止しました。');}});
metroRenderConfig();

// R-05-02: share the click generator and audio context without running the standalone
// metronome. Silent practice retains its existing clock/scoring path. Audio practice
// schedules clicks and scores analyser snapshots on the same audio-context clock;
// physical input/output latency is NOT calibrated.
function rhythmConfig(){
  const bpm=Number($('rhythmBpm').value),beats=Number($('rhythmBeats').value),unit=Number($('rhythmUnit').value),sub=Number($('rhythmSub').value),requested=Number($('rhythmTolerance').value);
  if(!Number.isInteger(bpm)||bpm<20||bpm>300||!Number.isInteger(beats)||beats<1||beats>12||![2,4,8].includes(unit)||![1,2,3,4].includes(sub)||![25,50,75,100,150].includes(requested))return null;
  const step=60000/bpm/sub,sensitivity=clampSensitivity($('rhythmSensitivity').value);
  const mode=$('rhythmMode').value;if(!['visual','audio'].includes(mode))return null;
  return {bpm,beats,unit,sub,requested,step,sensitivity,mode,sound:rhythmClickSound(),tolerance:Math.min(requested,Math.floor(step/2)-1)};
}
function rhythmNewStats(){return {next:0,targets:0,hits:0,misses:0,early:0,late:0,extras:0,count:0,sum:0,max:0,matched:0,pending:new Map(),extraSlots:new Map(),ambiguous:new Set(),uncertain:0,history:[],last:null};}
function rhythmBusy(){return ['starting','running','stopping'].includes(rhythm.phase);}
function rhythmClickSound(){const v=$('metroSound').value;return ['click','wood','beep','clear'].includes(v)?v:'click';}
function rhythmBlocked(cfg=rhythmConfig()){return Boolean(aecSelected||micJob||audioUnavailable()||audioOutputBusy()||metro.phase!=='idle'||document.hidden||(cfg?.mode==='audio'&&!duplexEnabled));}
function rhythmModeLabel(cfg){if(cfg?.preview)return '入力確認（採点なし）';return cfg?.mode==='audio'?'音＋視覚（AEC '+(cfg.aecActual===false?'OFF':'適用未確認')+'・未校正）':'視覚のみ';}
function rhythmSyncControls(){
  const busy=rhythmBusy(),cfg=rhythmConfig();
  const audioMode=cfg?.mode==='audio';
  const preview=busy&&rhythm.cfg?.preview===true;
  for(const id of ['rhythmMode','rhythmBpm','rhythmBeats','rhythmUnit','rhythmSub','rhythmTolerance'])practiceDisabled(id,busy);
  practiceDisabled('rhythmSensitivity',busy&&!(preview&&rhythm.phase==='running'));
  practiceDisabled('rhythmPreview',busy||!cfg||rhythmBlocked(cfg));
  practiceHidden('rhythmAudioPanel',!audioMode||aecSelected);
  practiceDisabled('rhythmVolume',!audioMode||aecSelected||audioUnavailable()||rhythm.phase==='starting'||rhythm.phase==='stopping'||!!metroAudioJob||!!referencePlayback);
  setText('rhythmVolumeValue',$('rhythmVolume').value+'%');
  setText('rhythmSoundInfo','クリック音：'+({click:'電子クリック',wood:'木製打楽器風',beep:'電子ビープ',clear:'明瞭クリック'})[rhythm.cfg&&busy?rhythm.cfg.sound:rhythmClickSound()]+'（メトロノームで変更）');
  practiceDisabled('rhythmStart',busy||!cfg||rhythmBlocked(cfg));
  practiceDisabled('rhythmStop',!['running','starting'].includes(rhythm.phase));
  practiceDisabled('rhythmReset',busy);
  practiceDisabled('rhythmAttach',busy||!rhythm.cfg||rhythm.stats.targets===0);
  if(!busy){
    const block=!cfg?'BPM等の設定を確認してください。':aecSelected?'リズム測定はAEC OFFにしてから開始してください。':audioMode&&!duplexEnabled?'設定で音声出力とマイクの同時使用をONにしてください。':rhythmBlocked(cfg)?'マイク・メトロノーム・基準音を停止してから開始してください。':'';
    setText('rhythmModeHint',block||(audioMode?'イヤホンで使用し、予備カウント中は発音しないでください。':'画面の拍に合わせて練習します。'));
    if(rhythm.phase==='idle')setText('rhythmStatus',block||'1小節の予備カウント後に測定します。');
  }
}
function rhythmShowConfig(){
  const cfg=rhythmConfig(),strip=$('rhythmBeatStrip');
  setText('rhythmSensitivityValue',clampSensitivity($('rhythmSensitivity').value)+'%');
  if(rhythm.phase==='running'&&rhythm.cfg?.preview&&cfg&&rhythm.cfg.sensitivity!==cfg.sensitivity){
    rhythm.cfg.sensitivity=cfg.sensitivity;rhythm.det=rhythmDetector();rhythm.lastSignal=null;
  }
  setText('rhythmEffectiveTolerance',cfg?'±'+cfg.tolerance+' ms':'—');
  setText('rhythmConfigHint',cfg&&cfg.step<110?'高速設定：短い発音や細分化は分離できない場合があります。':'BPMは選択した拍単位。判定幅は隣接する細分化間隔の半分未満に制限します。');
  if(cfg&&strip.children.length!==cfg.beats){
    strip.replaceChildren();
    for(let i=0;i<cfg.beats;i++){const el=document.createElement('span');el.className='rhythm-beat';el.dataset.current='no';el.textContent=String(i+1);strip.append(el);}
  }
  rhythmSyncControls();
}
function rhythmHistory(stats,item){stats.history.push(item);if(stats.history.length>48)stats.history.shift();}
function rhythmFinalizeTo(stats,cfg,elapsed){
  // Only complete nearest-slot windows are scored. An unfinished final window is not a miss.
  const last=Math.floor(elapsed/cfg.step-.5+1e-9);
  while(stats.next<=last){
    const i=stats.next++,delta=stats.pending.get(i);stats.pending.delete(i);
    const ambiguous=stats.ambiguous.delete(i),extras=stats.extraSlots.get(i)||0;stats.extraSlots.delete(i);
    if(delta===undefined&&ambiguous){stats.uncertain++;rhythmHistory(stats,{i,delta:null,kind:'uncertain'});continue;}
    stats.targets++;stats.extras+=extras;
    if(delta===undefined){stats.misses++;rhythmHistory(stats,{i,delta:null,kind:'miss'});continue;}
    stats.matched++;stats.sum+=Math.abs(delta);stats.max=Math.max(stats.max,Math.abs(delta));
    const kind=Math.abs(delta)<=cfg.tolerance?'hit':delta<0?'early':'late';
    if(kind==='hit')stats.hits++;else stats[kind]++;
    rhythmHistory(stats,{i,delta,kind});
  }
}
function rhythmRegister(stats,cfg,elapsed){
  if(elapsed< -cfg.step/2)return;
  const i=Math.round(elapsed/cfg.step);
  if(i<0||i<stats.next)return;
  stats.count++;
  const delta=elapsed-i*cfg.step;
  if(stats.pending.has(i)){
    stats.extraSlots.set(i,(stats.extraSlots.get(i)||0)+1);
    if(Math.abs(delta)<Math.abs(stats.pending.get(i)))stats.pending.set(i,delta);
    stats.last={delta,kind:'extra'};return;
  }
  stats.pending.set(i,delta);
  stats.last={delta,kind:Math.abs(delta)<=cfg.tolerance?'hit':delta<0?'early':'late'};
}
function rhythmMarkUncertain(stats,cfg,elapsed){
  if(elapsed< -cfg.step/2)return;
  const i=Math.round(elapsed/cfg.step);
  if(i>=stats.next){stats.ambiguous.add(i);if(!stats.pending.has(i))stats.last={delta:null,kind:'uncertain'};}
}
function rhythmSummary(stats){
  const denominator=stats.targets+stats.extras;
  return {score:denominator?100*stats.hits/denominator:null,mean:stats.matched?stats.sum/stats.matched:null,max:stats.matched?stats.max:null};
}
// R-2-001: independent short-window FFT detector; reused buffers and
// fixed 10 ms hops recover short onsets between display frames.
// Broadband noise is rejected by dominant spectral energy, not zero crossings.
let rhythmFFTCache=null;
function rhythmFFT(rate){
  const len=Math.max(32,Math.min(2048,Math.round(rate*.012)));
  let n=1;while(n<len)n*=2;
  if(rhythmFFTCache?.len===len)return rhythmFFTCache;
  const re=new Float64Array(n),im=new Float64Array(n),win=new Float64Array(len),cos=new Float64Array(n/2),sin=new Float64Array(n/2),rev=new Uint16Array(n),power=new Float64Array(n/2+1);
  for(let i=0;i<len;i++)win[i]=.5-.5*Math.cos(2*Math.PI*i/(len-1));
  for(let i=0;i<n/2;i++){cos[i]=Math.cos(-2*Math.PI*i/n);sin[i]=Math.sin(-2*Math.PI*i/n);}
  const bits=Math.log2(n);
  for(let i=0;i<n;i++){let r=0;for(let j=0;j<bits;j++)r=(r<<1)|((i>>j)&1);rev[i]=r;}
  return rhythmFFTCache={len,n,re,im,win,cos,sin,rev,power};
}
function rhythmSignal(data,rate,minHz,maxHz,gate,releaseGate,offset=0,concentration=.40){
  const f=rhythmFFT(rate),{len,n,re,im,win,cos,sin,rev,power}=f;
  const end=data.length-Math.max(0,Math.round(offset)),start=end-len;
  if(start<0)return {db:-160,tonal:false,ratio:0,frequency:null};
  let mean=0;for(let i=start;i<end;i++)mean+=data[i];mean/=len;
  let sum=0;for(let i=start;i<end;i++){const v=data[i]-mean;sum+=v*v;}
  const db=20*Math.log10(Math.max(1e-9,Math.sqrt(sum/len)));
  const short=Math.max(1,Math.round(rate*.005));let powerShort=0;
  for(let i=Math.max(start,end-short);i<end;i++){const v=data[i]-mean;powerShort+=v*v;}
  const fastDb=20*Math.log10(Math.max(1e-9,Math.sqrt(powerShort/short)));
  if(db<Math.min(releaseGate,-88))return {db,fastDb,tonal:false,ratio:0,frequency:null};
  re.fill(0);im.fill(0);
  for(let i=0;i<len;i++)re[rev[i]]=(data[start+i]-mean)*win[i];
  for(let size=2;size<=n;size*=2){
    const half=size/2,stride=n/size;
    for(let base=0;base<n;base+=size)for(let j=0;j<half;j++){
      const a=base+j,b=a+half,k=j*stride,x=re[b]*cos[k]-im[b]*sin[k],y=re[b]*sin[k]+im[b]*cos[k];
      re[b]=re[a]-x;im[b]=im[a]-y;re[a]+=x;im[a]+=y;
    }
  }
  const binHz=rate/n,lower=Math.max(1,Math.floor(minHz/binHz)),upper=Math.min(n/2-1,Math.ceil(maxHz/binHz));
  let total=0,peak=0,index=0;
  power[0]=re[0]*re[0]+im[0]*im[0];
  for(let i=1;i<=n/2;i++){
    const p=re[i]*re[i]+im[i]*im[i];power[i]=p;total+=p;
  }
  // A falling spectral skirt from an out-of-range low tone is not an in-range peak.
  for(let i=lower;i<=upper;i++)if(power[i]>peak&&power[i]>=power[i-1]&&power[i]>=power[i+1]){peak=power[i];index=i;}
  if(!index||!total)return {db,fastDb,tonal:false,ratio:0,frequency:null};
  const l=power[index-1]||0,c=power[index],r=power[index+1]||0,den=l-2*c+r;
  const shift=den<0?Math.max(-.5,Math.min(.5,.5*(l-r)/den)):0;
  const frequency=(index+shift)*binHz;
  let band=0;for(let i=Math.max(1,index-2);i<=Math.min(n/2,index+2);i++)band+=power[i];
  const ratio=band/total,avg=(total-band)/Math.max(1,n/2-5),prominence=peak/Math.max(1e-15,avg);
  // Tolerate frequency-bin uncertainty at configured edges but never
  // accept wideband energy simply because it crosses the amplitude gate.
  const tonal=frequency>=minHz*.92&&frequency<=Math.min(maxHz,rate/2)*1.04&&ratio>=concentration&&prominence>=12;
  return {db,fastDb,tonal,ratio,frequency:tonal?frequency:null};
}
function rhythmDetector(){return {sounding:false,candidate:null,release:null,last:-Infinity,quiet:[],floor:null,nextFrame:null,flashUntil:-Infinity,uncertainUntil:-Infinity,previousDb:-160,peakDb:-160};}
function rhythmThreshold(det,sens){
  const base=-50-.30*sens,margin=12-.045*sens;
  return Math.max(base,Math.min(base+18,(det.floor??-160)+margin));
}
function rhythmObserveNoise(det,signal){
  // Only non-tonal, non-sounding frames are used; a lower-quartile
  // estimate limits the influence of breath bursts and isolated clicks.
  if(det.sounding||signal.tonal||!Number.isFinite(signal.db))return;
  det.quiet.push(Math.max(-110,signal.db));if(det.quiet.length>40)det.quiet.shift();
  if(det.quiet.length>=8){const sorted=det.quiet.slice().sort((a,b)=>a-b);det.floor=sorted[Math.floor((sorted.length-1)*.25)];}
}
function rhythmDetect(det,signal,t,gate){
  // Short RMS tracks gaps that overlap a longer spectral frame. Rising level
  // and concentrated tonal content must agree; two 5ms frames confirm onset.
  const fast=signal.fastDb??signal.db,prior=det.previousDb;det.previousDb=fast;
  const tonal=signal.tonal&&signal.db>=gate&&fast>=gate-3;
  if(det.sounding){
    if(fast<gate-7||!signal.tonal){
      if(det.release===null)det.release=t;
      if(t-det.release>=10){det.sounding=false;det.release=null;det.candidate=null;}
    }else{
      det.release=null;
      // A substantial new attack after a trough also supports connected notes.
      const attack=tonal&&fast-prior>=12&&prior<=det.peakDb-10&&t-det.last>=25;
      det.peakDb=Math.max(det.peakDb,fast);
      if(attack){det.sounding=false;det.candidate=t;det.peakDb=fast;}
      else return null;
    }
    if(det.sounding)return null;
  }
  if(!tonal){det.candidate=null;return null;}
  if(det.candidate===null){det.candidate=t;return null;}
  if(t-det.candidate>20){det.candidate=t;return null;}
  if(t-det.candidate<4)return null;
  const estimated=det.candidate-5;det.candidate=null;det.sounding=true;det.release=null;det.peakDb=fast;
  if(estimated-det.last<20)return null;
  det.last=estimated;return estimated;
}
// Conservative attribution: timing AND the known synthesized click frequency
// must agree. A coincident same-pitch player note is fundamentally ambiguous;
// never silently discard it or claim echo removal. Mark the target unscored.
function rhythmClickAmbiguous(job,eventTime,frequency){
  if(!job||job.config.volume===0||!Number.isFinite(frequency))return false;
  const time=eventTime/1000,step=job.config.step,base=Math.floor((time-job.origin)/step);
  for(let i=Math.max(0,base-Math.ceil(.16/step));i<=Math.min(job.next-1,base+1);i++){
    const delay=time-job.origin-i*step;if(delay<-.020||delay>.160)continue;
    const expected=metroClickFrequency(job.config,i);
    if(Math.abs(frequency-expected)<=Math.max(75,expected*.045))return true;
  }
  return false;
}
function rhythmInputDisplay(signal=null,gate=null,flash=false,sounding=false,ambiguous=false){
  const db=signal?.db,level=Number.isFinite(db)?Math.max(0,Math.min(100,(db+90)/90*100)):0;
  const bar=$('rhythmInputBar'),mark=$('rhythmGateMark'),det=$('rhythmDetectLight');
  const width=level.toFixed(1)+'%',left=gate===null?'0%':Math.max(0,Math.min(100,(gate+90)/90*100)).toFixed(1)+'%';
  if(bar.style.width!==width)bar.style.width=width;
  if(mark.style.left!==left)mark.style.left=left;
  setText('rhythmInputLevel',Number.isFinite(db)?Math.max(-90,db).toFixed(1)+' dBFS':'— dBFS');
  setText('rhythmGateLevel',gate===null?'—':gate.toFixed(0)+' dBFS');
  const state=ambiguous?'uncertain':flash?'onset':sounding?'sounding':signal?.tonal&&db>=gate?'candidate':signal&&db>=gate?'noise':signal?'quiet':'idle';
  if(det.dataset.signal!==state)det.dataset.signal=state;
  setText('rhythmDetectLight',({uncertain:'混入疑い・判定保留',onset:'発音検出',sounding:'発音継続',candidate:'発音候補',noise:'雑音・非対象',quiet:'入力待ち',idle:'停止中'})[state]);
}
function rhythmProcessWave(wave,rate,t,bounds){
  const det=rhythm.det,cfg=rhythm.cfg,sens=cfg.sensitivity;
  if(det.nextFrame===null)det.nextFrame=t;
  const available=Math.min(150,Math.max(0,(wave.length-rhythmFFT(rate).len)/rate*1000));
  if(t-det.nextFrame>available){
    // Do not manufacture timing scores for unseen input after a long stall.
    rhythm.gap=true;return;
  }
  let latest=null,gate=rhythmThreshold(det,sens),count=0;
  while(det.nextFrame<=t+1e-6&&count++<32){
    const endAt=det.nextFrame,offset=(t-endAt)*rate/1000;gate=rhythmThreshold(det,sens);
    const signal=rhythmSignal(wave,rate,bounds[0],bounds[1],gate,gate-7,offset,.55-.0027*sens);
    const detected=rhythmDetect(det,signal,endAt,gate);
    rhythmObserveNoise(det,signal);
    if(detected!==null){
      const mixed=!cfg.preview&&cfg.mode==='audio'&&rhythmClickAmbiguous(rhythmAudioJob,detected,signal.frequency);
      if(cfg.preview){det.flashUntil=t+180;}
      else if(detected<rhythm.origin-cfg.step/2){
        rhythm.countInWarning=true;
        if(mixed)rhythm.clickWarning=true;
        det.uncertainUntil=mixed?t+180:det.uncertainUntil;
      }else if(mixed){
        rhythm.clickWarning=true;rhythmMarkUncertain(rhythm.stats,cfg,detected-rhythm.origin);det.uncertainUntil=t+180;
      }else{rhythmRegister(rhythm.stats,cfg,detected-rhythm.origin);det.flashUntil=t+180;}
    }
    latest=signal;det.nextFrame+=5;
  }
  if(latest){rhythm.lastSignal=latest;rhythm.lastGate=gate;}
  rhythmInputDisplay(rhythm.lastSignal,rhythm.lastGate,t<det.flashUntil,det.sounding,t<det.uncertainUntil);
  setText('rhythmMixStatus',cfg.preview?'入力確認中（採点なし）':rhythm.clickWarning?'クリック混入疑い：該当する発音を判定保留':rhythm.countInWarning?'予備カウント中に入力あり：周囲の音を確認':cfg.mode==='audio'?'混入未確認（除去保証なし）':'視覚のみ・再生音なし');
}
function rhythmRenderStats(){
  const s=rhythm.stats,m=rhythmSummary(s),ms=v=>v===null?'—':Math.round(v)+' ms';
  const c=rhythm.cfg;setText('rhythmResultConfig',c?rhythmModeLabel(c)+' ｜ '+c.bpm+' BPM ｜ '+c.beats+'/'+c.unit+' ｜ '+c.sub+'分割 ｜ ±'+c.tolerance+' ms ｜ 感度 '+c.sensitivity+'%':'まだ測定していません。');
  setText('rhythmScore',m.score===null?'—':m.score.toFixed(1)+'%');
  setText('rhythmCount',s.count);setText('rhythmTargets',s.targets);setText('rhythmUncertain',s.uncertain);setText('rhythmHits',s.hits+' / '+s.misses);
  setText('rhythmEarlyLate',s.early+' / '+s.late);setText('rhythmExtras',s.extras);
  setText('rhythmMean',ms(m.mean));setText('rhythmMax',ms(m.max));
  const v=s.last;
  setText('rhythmVerdict',v?({hit:'許容範囲内',early:'早い',late:'遅い',extra:'余分な発音',uncertain:'判定保留'})[v.kind]:'—');
  $('rhythmVerdict').dataset.verdict=v?.kind||'none';
  setText('rhythmDelta',v&&Number.isFinite(v.delta)?signedFixed(v.delta,0)+' ms':'— ms');
  if(!$('practiceRhythmPanel').hidden&&!$('view-training').hidden)rhythmDraw();
}
function rhythmDraw(){
  const el=$('rhythmGraph'),w=el.clientWidth||340,h=160,scale=Math.min(2,window.devicePixelRatio||1);
  if(el.width!==Math.round(w*scale))el.width=Math.round(w*scale);
  if(el.height!==Math.round(h*scale))el.height=Math.round(h*scale);
  const g=el.getContext('2d');if(!g)return;
  g.setTransform(scale,0,0,scale,0,0);g.clearRect(0,0,w,h);
  const cfg=rhythm.cfg||rhythmConfig(),bound=cfg?cfg.step/2:250,tol=cfg?cfg.tolerance:50,L=32,R=w-8,T=12,B=h-20,M=(T+B)/2,Y=v=>M-v/bound*(B-T)/2;
  g.fillStyle='#8192a6';g.font='10px sans-serif';
  g.fillText('+'+Math.round(bound),1,T+4);g.fillText('0',8,M+3);g.fillText('−'+Math.round(bound),1,B);
  if(g.fillRect){g.fillStyle='rgba(75,172,126,.19)';g.fillRect(L,Y(tol),R-L,Y(-tol)-Y(tol));}
  g.strokeStyle='#697f90';g.lineWidth=1;g.beginPath();g.moveTo(L,M);g.lineTo(R,M);g.stroke();
  const hist=rhythm.stats.history;
  for(let k=0;k<hist.length;k++){
    const p=hist[k],x=L+(R-L)*(k+.5)/48,y=p.delta===null?M:Y(Math.max(-bound,Math.min(bound,p.delta)));
    g.strokeStyle=p.kind==='hit'?'#9BE8AC':p.kind==='miss'?'#8192a6':'#F0CB93';g.lineWidth=2;g.beginPath();
    if(p.delta===null){g.moveTo(x-3,y-3);g.lineTo(x+3,y+3);g.moveTo(x+3,y-3);g.lineTo(x-3,y+3);}
    else{g.moveTo(x,M);g.lineTo(x,y);g.moveTo(x-2,y);g.lineTo(x+2,y);}
    g.stroke();
  }
}
function rhythmPosition(index,countIn,lit){
  const cfg=rhythm.cfg;
  const beat=cfg?Math.floor(((index%(cfg.beats*cfg.sub))+(cfg.beats*cfg.sub))%(cfg.beats*cfg.sub)/cfg.sub):0;
  const part=cfg?((index%cfg.sub)+cfg.sub)%cfg.sub+1:0;
  const running=rhythm.phase==='running'&&cfg;
  setText('rhythmPosition',running?(countIn?'準備 ':'拍 ')+(beat+1)+'/'+cfg.beats+' · '+part+'/'+cfg.sub:rhythm.phase==='starting'?'マイク準備中':'停止中');
  $('rhythmDisplay').dataset.pulse=lit?'yes':'no';
  for(let i=0;i<$('rhythmBeatStrip').children.length;i++)$('rhythmBeatStrip').children[i].dataset.current=running&&i===beat?'yes':'no';
}
// Absolute-phase click scheduler; same synthesis and volume curve as standalone metro.
function rhythmClickPump(job){
  if(rhythmAudioJob!==job||job.finishing||rhythm.phase!=='running')return;
  try{
    const now=job.audio.currentTime,step=job.config.step;
    if(job.audio.state!=='running'||job.origin+job.next*step<now+.004){
      void rhythmFinish('クリックの同期が中断されたため終了しました。再開してください。');return;
    }
    let scheduled=0;
    while(job.origin+job.next*step<=now+.12&&scheduled<16){
      metroClick(job,job.next,job.origin+job.next*step);job.next++;scheduled++;
    }
    job.timer=setTimeout(()=>rhythmClickPump(job),25);
  }catch(e){void rhythmFinish('クリックを停止しました：'+e.message);}
}
function startRhythmClicks(cfg){
  const job={audio:null,volumeBus:null,volumeRamp:null,origin:0,next:0,nodes:new Set(),finishing:false,timer:null,
    config:{bpm:cfg.bpm,beats:cfg.beats,unit:cfg.unit,sub:cfg.sub,step:cfg.step/1000,sound:cfg.sound,
      volume:volumeProfiles.offMetro,accents:Array.from({length:cfg.beats},(_,i)=>i===0?2:1)}};
  rhythmAudioJob=job;
  const group=acquireAudio(job,'metro');job.audio=group.c;
  if(job.audio!==ctx||ctx.state!=='running')throw Error('共通の音声処理を開始できません。');
  initVolumeBus(job,metroVolumeLevel(job.config.volume));
  job.origin=job.audio.currentTime+.12;
  rhythm.origin=(job.origin+cfg.step*cfg.beats*cfg.sub/1000)*1000;
  rhythmClickPump(job);
}
async function stopRhythmClicks(){
  const job=rhythmAudioJob;if(!job||job.finishing)return;
  job.finishing=true;clearTimeout(job.timer);
  for(const node of job.nodes){try{node.osc.onended=null;node.osc.stop();}catch{}try{node.osc.disconnect();node.gain.disconnect();}catch{}}
  job.nodes.clear();try{job.volumeBus?.disconnect();}catch{}
  await releaseAudio(job);
  if(rhythmAudioJob===job){rhythmAudioJob=null;markOutputEnd();}
}
function rhythmTick(t,token){
  if(token!==rhythm.token||rhythm.phase!=='running')return;
  if(!active||!an||held||noiseTrial||document.hidden||ctx?.state!=='running'){
    void rhythmFinish('測定状態が変わったため練習を終了しました。');return;
  }
  if(rhythm.lastFrame!==null&&t-rhythm.lastFrame>250){void rhythmFinish('画面が一時停止したため練習を終了しました。');return;}
  rhythm.lastFrame=t;
  const cfg=rhythm.cfg,audio=cfg.mode==='audio'&&!cfg.preview;
  try{
    if(audio&&(!rhythmAudioJob||rhythmAudioJob.finishing||rhythmAudioJob.audio!==ctx))throw Error('クリックの同期が失われました。');
    an.getFloatTimeDomainData(rhythm.wave);
    // Read the audio clock adjacent to the analyser snapshot. The mic/output
    // pipelines can still have unknown device latency; this is not calibration.
    const clock=audio?ctx.currentTime*1000:t;
    if(audio&&rhythmAudioJob.origin+rhythmAudioJob.next*rhythmAudioJob.config.step<clock/1000+.004){void rhythmFinish('クリックの同期が中断されたため終了しました。再開してください。');return;}
    if(rhythm.origin===null)rhythm.origin=clock+cfg.step*cfg.beats*cfg.sub;
    const previousClock=rhythm.lastClock;rhythm.lastClock=clock;
    const elapsed=clock-rhythm.origin;
    if(elapsed>=900000){void rhythmFinish('15分の練習を終了しました。');return;}
    if(audio&&clock<rhythmAudioJob.origin*1000){
      setText('rhythmPosition','準備中');$('rhythmDisplay').dataset.pulse='no';
      rhythm.raf=requestAnimationFrame(next=>rhythmTick(next,token));return;
    }
    if(cfg.preview){setText('rhythmPosition','入力確認中');$('rhythmDisplay').dataset.pulse='no';}
    else rhythmPosition(Math.floor(elapsed/cfg.step),elapsed<0,((elapsed%cfg.step)+cfg.step)%cfg.step<Math.min(90,cfg.step/2));
    const bounds=$('range').value.split(',').map(Number);
    rhythmProcessWave(rhythm.wave,ctx.sampleRate,clock,bounds);
    if(rhythm.gap){rhythm.lastClock=previousClock;void rhythmFinish('入力処理が中断しました。未観測の拍は採点せず終了します。');return;}
    if(!cfg.preview)rhythmFinalizeTo(rhythm.stats,cfg,elapsed-100);
    if(!cfg.preview&&elapsed>=0&&!rhythm.scoring){rhythm.scoring=true;setText('rhythmStatus','測定中：各発音の間に短い無音を入れてください。'+(audio&&cfg.aecActual!==false?' AEC適用未確認。':''));}
    if(t-rhythm.lastRender>=100){rhythm.lastRender=t;rhythmRenderStats();}
    rhythm.raf=requestAnimationFrame(next=>rhythmTick(next,token));
  }catch(e){void rhythmFinish('リズム測定を終了しました：'+e.message);}
}
async function rhythmStart(preview=false){
  const cfg=rhythmConfig();if(rhythmBusy()||!cfg||rhythmBlocked(cfg))return;
  cfg.preview=preview===true;
  rhythm.phase='starting';rhythm.cancel=false;rhythm.cfg=cfg;rhythm.stats=rhythmNewStats();rhythm.origin=null;
  rhythm.lastFrame=null;rhythm.lastClock=null;rhythm.countInWarning=false;rhythm.clickWarning=false;rhythm.gap=false;rhythm.lastRender=-Infinity;rhythm.scoring=false;
  rhythm.det=rhythmDetector();rhythm.lastSignal=null;rhythm.lastGate=null;rhythmInputDisplay();
  const token=++rhythm.token;rhythmShowConfig();rhythmRenderStats();rhythmPosition(0,false,false);
  setText('rhythmStatus','マイクを準備しています。');
  await start(true);
  if(token!==rhythm.token)return;
  if(!active||!an||!ctx||rhythm.cancel||document.hidden||practiceTool!=='rhythm'||$('view-training').hidden){
    await rhythmFinish('練習を開始できませんでした。マイクの許可・AEC OFF・状態を確認してください。');return;
  }
  cfg.aecActual=aecActual();
  rhythm.wave=new Float32Array(an.fftSize);rhythm.phase='running';
  try{if(cfg.mode==='audio'&&!cfg.preview)startRhythmClicks(cfg);}
  catch(e){await rhythmFinish('クリックを開始できません：'+e.message);return;}
  if(token!==rhythm.token||rhythm.phase!=='running')return;
  rhythmRenderStats();syncReferenceControls();
  setText('rhythmStatus',cfg.preview?'発音して感度を調整し、停止して練習開始してください。':'予備カウント中：1小節後に発音を始めてください。'+(cfg.mode==='audio'&&cfg.aecActual!==false?' AEC適用未確認。':''));
  rhythm.raf=requestAnimationFrame(t=>rhythmTick(t,token));
}
async function rhythmFinish(message='練習を停止しました。',closeMic=true){
  if(!['starting','running'].includes(rhythm.phase))return;
  const wasRunning=rhythm.phase==='running';
  rhythm.cancel=true;rhythm.phase='stopping';rhythm.token++;cancelAnimationFrame(rhythm.raf);
  rhythm.wave=null;rhythmFFTCache=null;rhythm.lastSignal=null;rhythm.lastGate=null;rhythmInputDisplay();
  if(wasRunning&&!rhythm.cfg?.preview&&rhythm.origin!==null&&rhythm.lastClock!==null){
    rhythmFinalizeTo(rhythm.stats,rhythm.cfg,rhythm.lastClock-rhythm.origin-100);
  }
  rhythm.stats.pending.clear();rhythm.stats.extraSlots.clear();rhythm.stats.ambiguous.clear();
  rhythmPosition(0,false,false);rhythmRenderStats();rhythmSyncControls();flushVolumeProfiles();
  // Cancel scheduled nodes before waiting for the mic release. Both are owners
  // of one audio context; whichever releases last closes it.
  const tasks=[stopRhythmClicks()];
  if(closeMic&&micJob?.rhythm)tasks.push(stop());
  await Promise.allSettled(tasks);
  rhythm.phase='stopped';if(rhythm.cfg?.preview)setText('rhythmMixStatus','入力確認終了（採点なし）');setText('rhythmStatus',message);syncReferenceControls();describeReferenceAvailability();
}
function rhythmReset(){
  if(rhythmBusy())return;
  rhythm.phase='idle';rhythm.cfg=null;rhythm.stats=rhythmNewStats();setText('rhythmMixStatus','未確認');rhythmInputDisplay();rhythmPosition(0,false,false);rhythmShowConfig();rhythmRenderStats();
}
function rhythmMemo(){
  if(rhythmBusy()||!rhythm.cfg||!rhythm.stats.targets)return;
  const c=rhythm.cfg,s=rhythm.stats,m=rhythmSummary(s),fmt=v=>v===null?'—':Math.round(v)+' ms';
  const lines=['【リズム練習・未校正】',rhythmModeLabel(c),c.bpm+' BPM / '+c.beats+'/'+c.unit+' / '+c.sub+'分割 / 許容±'+c.tolerance+' ms / 感度 '+c.sensitivity+'%',
    '成功率：'+(m.score===null?'—':m.score.toFixed(1)+'%')+'（'+s.hits+'/'+(s.targets+s.extras)+'）',
    '発音検出：'+s.count+' / 採点済み目標：'+s.targets+' / 判定保留：'+s.uncertain+' / 未発音：'+s.misses+' / 余分：'+s.extras,
    '許容外：早い '+s.early+' / 遅い '+s.late,'平均絶対誤差：'+fmt(m.mean)+' / 最大：'+fmt(m.max),
    '入出力・画面遅延未校正。未完了の拍は採点外。'+(c.mode==='audio'?' 再生音混入の可能性あり。研究測定値ではありません。':'')];
  const memo=$('memo'),block=lines.join('\n');
  if(!memo.value.includes(block))memo.value+=(memo.value.trim()?'\n\n':'')+block;
  openChildView('experiment');
}
$('practiceRhythmTool').addEventListener('click',()=>selectPracticeTool('rhythm'));
for(const id of ['rhythmBpm','rhythmBeats','rhythmUnit','rhythmSub','rhythmTolerance'])$(id).addEventListener(id==='rhythmBpm'?'input':'change',rhythmShowConfig);
$('rhythmSensitivity').addEventListener('input',rhythmShowConfig);
$('rhythmMode').addEventListener('change',rhythmShowConfig);
$('rhythmVolume').addEventListener('input',()=>{saveVolume('Metro','rhythmVolume');rhythmSyncControls();});
$('rhythmVolume').addEventListener('change',flushVolumeProfiles);
$('rhythmStart').addEventListener('click',()=>rhythmStart(false));
$('rhythmPreview').addEventListener('click',()=>rhythmStart(true));
$('rhythmStop').addEventListener('click',()=>rhythmFinish());
$('rhythmReset').addEventListener('click',rhythmReset);
$('rhythmAttach').addEventListener('click',rhythmMemo);
rhythmShowConfig();
rhythmRenderStats();

// D-003: one visible view, four root tabs and in-app back navigation.
function showView(name){
  if(viewName==='training'&&name!=='training'&&practiceTool==='rhythm'&&rhythmBusy())void rhythmFinish('練習画面を離れたため終了しました。');
  viewName=name;
  for(const key of Object.keys(viewLabels))$('view-'+key).hidden=key!==name;
  for(const b of document.querySelectorAll('.bottom-nav [data-view]')){
    if(b.dataset.view===primaryView)b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  }
  setText('pageLabel',viewLabels[name]);
  renderPracticeClock();
  if(name==='analysis'){
    setText('spectrumStatus',lastSpectrum?(held?'ホールド中のスペクトル（相対レベル）':'直近のスペクトル（相対レベル）'):'マイク測定を開始するとスペクトルを表示します。');
    requestAnimationFrame(()=>{if(viewName==='analysis')redrawAnalysis();});
  }
  window.scrollTo({top:0,behavior:'auto'});
}
function openView(name){
  if(!primaryViews.has(name))return;
  primaryView=name;viewTrail=[];showView(name);
}
function openChildView(name){
  if(!Object.prototype.hasOwnProperty.call(viewLabels,name)||primaryViews.has(name)||viewName===name)return;
  viewTrail.push(viewName);showView(name);
}
function backView(){
  if(!viewTrail.length){openView(primaryView);return;}
  showView(viewTrail.pop());
}
for(const b of document.querySelectorAll('[data-view]'))b.addEventListener('click',()=>{
  if(b.id==='spectrumLink')openAnalysisPane('frequency');
  const name=b.dataset.view;
  if(primaryViews.has(name))openView(name);else openChildView(name);
});
for(const b of document.querySelectorAll('[data-back]'))b.addEventListener('click',backView);
// E-002: proxy to the existing buttons synchronously; one microphone/session/capture path.
for(const [id,mirror] of Object.entries(analysisControlIds)){
  $(mirror).addEventListener('click',()=>$(id).click());
}

// Reflect existing save/restore outcomes without changing the data pipeline.
const syncSaveStatus=()=>{for(const id of ['recordStatus','recordsStatus'])$(id).textContent=$('saveStatus').textContent;};
const saveObserver=new MutationObserver(syncSaveStatus);
saveObserver.observe($('saveStatus'),{subtree:true,childList:true,characterData:true});
syncSaveStatus();
// Target choices and response controls affect only presentation and isolated tone playback.
$('targetNote').addEventListener('change',()=>refreshTargetSettings(true));
$('targetCustomHz').addEventListener('input',()=>refreshTargetSettings(true));
$('targetTolerance').addEventListener('change',()=>refreshTargetSettings(false));
$('tunerResponse').addEventListener('change',()=>refreshTargetSettings(true));
$('referenceDuration').addEventListener('change',()=>{syncReferenceControls();describeReferenceAvailability();});
$('referenceCustomSeconds').addEventListener('input',()=>{syncReferenceControls();describeReferenceAvailability();});
$('referenceVolume').addEventListener('input',()=>{saveVolume('Ref','referenceVolume');syncReferenceControls();describeReferenceAvailability();});$('referenceVolume').addEventListener('change',flushVolumeProfiles);
$('referencePlay').addEventListener('click',()=>playReferenceTone(false));
$('referenceAlternate').addEventListener('click',()=>playReferenceTone(true));
$('referenceStop').addEventListener('click',()=>{if(referencePlayback)return finishReferenceTone(referencePlayback,'基準音の再生を停止しました。');});
refreshTargetSettings(true);
openView('measure');
updateHistoryControls();
