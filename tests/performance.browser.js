// Injected into the app's closure ONLY by tests/serve.cjs at /tests.
// Uses real browser Web Audio offline rendering. No microphone or audio output.
(async function runPerformanceChecks() {
  var results = [];
  // Keep automatic saves off; persistence checks create and delete only their own ID.
  storeOK = false;
  clearTimeout(autoTimer);
  var runtimeErrors = [];
  window.addEventListener('error', function (e) { runtimeErrors.push(e.message); });
  window.addEventListener('unhandledrejection', function (e) { runtimeErrors.push(String(e.reason)); });
  // Offline contexts start with startRendering(), not the live user-gesture resume.
  // Only that live activation boundary is bypassed; synthesis and routing are real.
  var liveWake = wake;
  wake = function () { if (!(ctx instanceof OfflineAudioContext)) liveWake(); };
  var output = document.createElement('pre');
  output.id = 'test-results';
  output.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:100;background:#10151c;color:white;padding:20px;white-space:pre-wrap;user-select:text';
  document.body.appendChild(output);
  function assert(value, message) { if (!value) throw new Error(message); }
  async function check(name, fn) {
    try { var metrics = await fn(); results.push({name:name,pass:true,metrics:metrics||null}); }
    catch (e) { results.push({name:name,pass:false,error:e.stack||String(e)}); }
    output.textContent = JSON.stringify(results, null, 2);
  }
  function offline(seconds) {
    playing=false;clearInterval(timer);clearInterval(apTimer);apOn=false;
    releaseAllInputs(); sourceNodes=new Set(); voices.clear();
    ctx=new OfflineAudioContext(2,Math.ceil(44100*seconds),44100);
    outGain=ctx.createGain(); outGain.gain.value=.8*OUTPUT_HEADROOM;outGain.connect(ctx.destination);
    buildMixGraph();
    noiseBuf=ctx.createBuffer(1,88200,44100);
    var data=noiseBuf.getChannelData(0),seed=7;
    for(var i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)|0;data[i]=seed/2147483648;}
    tempoSegments=[{at:0,anchor:0,bpm:120}];bpm=120;quantOn=false;visQ=[];
    pending=[];pendingScene=null;active=[null,null,null,null,null,null,null,null];
    mode='synth'; bankIdx=0;COLS=8;ROWS_N=8;djMode=0;rollLayer=-1;
    return ctx;
  }
  function metrics(buf,start,end) {
    var sum=0,peak=0,n=0;
    for(var c=0;c<buf.numberOfChannels;c++){
      var data=buf.getChannelData(c),from=Math.floor((start||0)*buf.sampleRate),to=Math.min(data.length,Math.ceil((end||buf.duration)*buf.sampleRate));
      for(var i=from;i<to;i++){assert(Number.isFinite(data[i]),'non-finite audio');peak=Math.max(peak,Math.abs(data[i]));sum+=data[i]*data[i];n++;}
    }
    return {peak:peak,rms:Math.sqrt(sum/Math.max(1,n)),peakDbfs:peak?20*Math.log10(peak):null};
  }
  await check('DJ modes, labels, stop color, and all eight loop slots',function(){
    offline(1);setBank(2);
    assert(pads.length===25,'DJ pad count');
    setDJMode(2);assert(padAt(1,0).getAttribute('aria-label')==='타악기 열린햇','sample label');
    assert(padAt(4,4).getAttribute('aria-label')==='모든 소리 정지','stop label');
    assert(getComputedStyle(document.documentElement).getPropertyValue('--f-stop').trim()!=='','stop color');
    setDJMode(0);djPage=1;paintPads();assert(capFor(0,0)==='빌드','pattern 5 visible');
    playing=true;press(0,0,1,'test:loop');releaseInput('test:loop');
    assert(pending[0].col===4,'pattern 5 selectable');playing=false;pending=[];
    return {pads:pads.length,fifthPattern:capFor(0,0)};
  });
  await check('held rolls clear on mode switch and panic/restart',function(){
    offline(1);setBank(2);setDJMode(1);playing=true;
    press(0,0,1,'test:a');press(1,1,1,'test:b');assert(rollLayer===1,'last held');
    releaseInput('test:b');assert(rollLayer===0,'previous held restored');
    setDJMode(2);releaseInput('test:a');assert(rollLayer===-1,'mode change release');
    setDJMode(1);press(0,0,1,'test:c');panicAll();
    assert(rollLayer===-1&&heldInputs.size===0,'panic release');
    start();assert(rollLayer===-1,'no roll on restart');stopSeq();
  });
  await check('DOM keyboard events: shifted number and early Shift release',function(){
    offline(1);setBank(0);
    document.dispatchEvent(new KeyboardEvent('keydown',{code:'Digit1',key:'!',shiftKey:true,bubbles:true}));
    assert(heldInputs.has('key:Digit1'),'Shift+1 captured');assert(sourceNodes.size>0,'drum scheduled');
    document.dispatchEvent(new KeyboardEvent('keyup',{code:'ShiftLeft',key:'Shift',bubbles:true}));
    document.dispatchEvent(new KeyboardEvent('keyup',{code:'Digit1',key:'1',bubbles:true}));
    assert(!heldInputs.has('key:Digit1'),'release despite modifier change');
    silenceAudio();
  });
  await check('scene changes all four layers on a bar boundary',function(){
    offline(1);setBank(2);playing=true;queueScene(3);
    scheduleStep(15,.1,15);assert(active[0]===null,'no early scene');
    scheduleStep(16,.2,16);assert(active.slice(0,4).join(',')==='0,0,0,1','scene layers');
    assert(pendingScene===null,'scene consumed');playing=false;
  });
  await check('panic silences current sound, reverb, and future sources',async function(){
    var ac=offline(1.5);
    playSound('chords',1,function(){superChord([57,60,64],.03,1,1);});
    playSound('fx',1,function(){airHorn(.8);});
    var paused=ac.suspend(.25).then(function(){panicAll();return ac.resume();});
    var rendered=ac.startRendering();await paused;var buf=await rendered;
    var before=metrics(buf,.08,.2),after=metrics(buf,.29,1.5);
    assert(before.peak>.001,'audio existed before stop');assert(after.peak<1e-6,'audio remains after panic');
    return {before:before,after:after};
  });
  await check('new notes after panic do not revive old reverb',async function(){
    var ac=offline(1.5);
    playSound('chords',1,function(){superChord([57,60,64],.02,1,1);});
    var paused=ac.suspend(.25).then(function(){panicAll();playSound('drums',1,function(){kick(.8,1);});return ac.resume();});
    var render=ac.startRendering();await paused;var buf=await render;
    var gap=metrics(buf,.3,.7),restart=metrics(buf,.8,1.1);
    assert(gap.peak<1e-6,'old tail revived');assert(restart.peak>.001,'new graph silent');return {gap:gap,restart:restart};
  });
  await check('note mode gate releases before its sustained duration',async function(){
    var ac=offline(1);setBank(2);setDJMode(3);gateNotes=true;press(0,0,1,'test:gate');
    var paused=ac.suspend(.2).then(function(){releaseInput('test:gate');return ac.resume();});
    var render=ac.startRendering();await paused;var buf=await render;
    var head=metrics(buf,.04,.15),tail=metrics(buf,.7,1);
    assert(head.peak>.001,'held note silent');assert(tail.rms<head.rms*.2,'held note did not release');
    return {head:head,tail:tail};
  });
  await check('velocity controls synthesized output strength',async function(){
    var ac=offline(1);playSound('bass',.2,function(){sub808(33,.05,.3,1);});var quiet=metrics(await ac.startRendering(),.05,.4);
    ac=offline(1);playSound('bass',1,function(){sub808(33,.05,.3,1);});var loud=metrics(await ac.startRendering(),.05,.4);
    assert(loud.rms>quiet.rms*1.3,'velocity ignored');return {quiet:quiet,loud:loud};
  });
  await check('part mute includes wet signal',async function(){
    mixSettings.chords.level=0;var ac=offline(1);
    playSound('chords',1,function(){superChord([57,60,64],.1,.4,1);});
    var m=metrics(await ac.startRendering());mixSettings.chords.level=.75;
    assert(m.peak<1e-7,'muted part leaks into output');return m;
  });
  await check('full DJ arrangement plus repeated FX stays finite below full scale',async function(){
    var ac=offline(5);setBank(2);active=[0,0,0,0,null];pumpAmt=.75;
    for(var s=0;s<32;s++)scheduleStep(s,.05+s*.125,s);
    for(var f=0;f<6;f++)playSound('fx',1,function(){airHorn(.05+f*.35);});
    var m=metrics(await ac.startRendering());assert(m.peak<1,'output exceeds sample full scale');return m;
  });
  await check('performance recording tap hears the mix, survives panic, and stays below full scale',async function(){
    var ac=offline(4);setBank(2);active=[0,0,0,0,null];pumpAmt=.75;
    outGain.gain.value=0; // speaker path off: only the recording tap reaches the destination
    attachTakeTap().connect(ac.destination);
    for(var s=0;s<16;s++)scheduleStep(s,.05+s*.125,s);
    for(var f=0;f<4;f++)playSound('fx',1,function(){airHorn(.05+f*.35);});
    var paused=ac.suspend(2.5).then(function(){panicAll();playSound('drums',1,function(){kick(3,1);});return ac.resume();});
    var render=ac.startRendering();await paused;var buf=await render;detachTakeTap();
    var mix=metrics(buf,.05,2.45),gap=metrics(buf,2.6,2.95),after=metrics(buf,3,3.5);
    assert(mix.peak>.01,'recording tap is silent');assert(mix.peak<1,'recording clips at full scale');
    assert(gap.peak<1e-6,'panic did not silence the recording');assert(after.peak>.001,'recording lost after panic rebuilt the graph');
    return {mix:mix,after:after};
  });
  await check('performance recording trims lead-in silence, fades edges, and rejects silence',function(){
    offline(1);var sr=44100,b=ctx.createBuffer(2,sr*3,sr);
    for(var c=0;c<2;c++){var d=b.getChannelData(c);for(var i=sr;i<sr*2;i++)d[i]=.5*Math.sin(2*Math.PI*440*i/sr);}
    var t=trimTake(b);assert(t,'audible take rejected');
    assert(t.duration>1.25&&t.duration<1.31,'trimmed length '+t.duration);
    assert(t.getChannelData(0)[0]===0,'fade in');assert(t.getChannelData(1)[t.length-1]===0,'fade out');
    assert(wavFromBuffer(t).length===44+t.length*4,'stereo wav size');
    assert(trimTake(ctx.createBuffer(2,sr,sr))===null,'silent take accepted');
    var hiss=ctx.createBuffer(1,sr,sr);hiss.getChannelData(0).fill(.001);
    assert(trimTake(hiss)===null,'near-silent take accepted');
    return {trimmed:t.duration};
  });
  await check('editor source grid and stereo boundary fade',function(){
    offline(1);var b=ctx.createBuffer(2,44100,44100);b.getChannelData(0).fill(.5);b.getChannelData(1).fill(-.5);
    openEditor(b,'fixture.wav',{r:0,c:0});$('sourcebpm').value=120;$('sourcebeat').value=.1;
    assert(Math.abs(snapT(.59)-.6)<1e-7,'source grid');
    var cut=trimBuffer(b,.1,.6,true);
    assert(cut.length===22050,'trim length');assert(cut.getChannelData(0)[0]===0,'fade in');
    assert(cut.getChannelData(1)[cut.length-1]===0,'fade out');
    closeEditor();
  });
  await check('saved and legacy boards retain lights through IndexedDB and ZIP export',async function(){
    offline(1);var enc=new TextEncoder(),id='review-fixture-'+Date.now();
    var sample=ctx.createBuffer(1,4410,44100);sample.getChannelData(0).fill(.1);
    var zip=await makeZip([
      {name:'info',data:enc.encode('title=Review fixture\nbuttonX=8\nbuttonY=8\nchain=2\n')},
      {name:'keySound',data:enc.encode('1 1 1 tone.wav\n')},
      {name:'sounds/tone.wav',data:wavFromBuffer(sample)},
      {name:'keyLED/1 1 1 2',data:enc.encode('on 1 1 FF0000\ndelay 100\noff 1 1\n')}
    ]);
    await loadPack(new File([zip],'review-fixture.zip',{type:'application/zip'}));
    assert(pack.title==='Review fixture'&&pack.leds.size===1,'fixture import');
    var saved=snapshot(id,'Review fixture');
    try {
      await idbPut(saved);var stored=await idbGet(id);
      blankBoard('Other board');undoStack.push(['unrelated edit']);undoBtn.disabled=false;
      await restore(stored);
      assert(undoStack.length===0&&undoBtn.disabled,'old undo survived restore');
      assert(pack.leds.get('1:1:1').ev[0].color==='#FF0000','stored LED color lost');
      delete stored.leds;await restore(stored);
      assert(pack.leds.get('1:1:1').loop===2,'legacy ZIP lightshow not recovered');
      var exported=null,originalSave=saveBlob;
      saveBlob=function(blob){exported=blob;};
      try{await exportPack();}finally{saveBlob=originalSave;}
      assert(exported,'export failed');
      var contents=readZip(await exported.arrayBuffer());
      var ledFile=contents.files.find(function(f){return f.name==='keyLED/1 1 1 2';});
      assert(ledFile,'exported LED file missing');
      var lightText=new TextDecoder().decode(await zipRead(contents,ledFile));
      assert(lightText.includes('FF0000')&&lightText.includes('100'),'exported light events changed');
      return {storedLights:saved.leds.length,exportedFiles:contents.files.length,legacyRecovered:true};
    } finally {await idbDel(id);stopAll();stopAllLights();}
  });
  await check('cancelled wormhole stays on its page; natural audio end changes page',async function(){
    var ac=offline(.5),sample=ac.createBuffer(1,4410,44100);
    blankBoard('Wormhole fixture');pack.chains=2;setMode('pack');chain=1;
    pack.map.set('1:1:1',{i:0,items:[{path:'test:worm',label:'worm.wav',loop:1,worm:2}]});
    decoded.set('test:worm',sample);
    packTrigger(1,1,1,0);stopVoiceAt('1:1:1',.02);
    await ac.startRendering();await new Promise(function(resolve){setTimeout(resolve,20);});
    assert(chain===1,'stopped audio switched page');
    ac=offline(.5);setMode('pack');chain=1;decoded.set('test:worm',sample);
    packTrigger(1,1,1,0);await ac.startRendering();
    await new Promise(function(resolve){setTimeout(resolve,20);});
    assert(chain===2,'natural completion did not switch page');
  });
  playing=false;clearInterval(timer);clearInterval(apTimer);releaseAllInputs();
  await new Promise(function(resolve){setTimeout(resolve,0);});
  if (runtimeErrors.length) results.push({name:'uncaught browser errors',pass:false,error:runtimeErrors.join('\n')});
  var report={passed:results.filter(function(r){return r.pass;}).length,total:results.length,results:results};
  output.textContent=JSON.stringify(report,null,2);output.dataset.complete='true';
  document.title=report.passed===report.total?'PASS · 패드64 검증':'FAIL · 패드64 검증';
  await fetch('/results',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});
})();
