(function (global) {
  "use strict";
  var O = global.OpenImport;
  // Mono 11025 Hz. Compare relative band energy, transient shape and duration,
  // so copies at different playback levels stay close.
  function describe(samples) {
    var rate = 11025, hop = 110, n = samples.length;
    var bands = [90, 250, 700, 1800, 3600];
    var coeff = bands.map(function (f) { return 1 - Math.exp(-2 * Math.PI * f / rate); });
    var low = new Float64Array(5), energy = new Float64Array(6);
    var frames = [], total = 0, peak = 0, crossings = 0, block = 0;
    for (var i = 0; i < n; i++) {
      var x = samples[i], prev = 0;
      peak = Math.max(peak, Math.abs(x));
      total += x*x;
      block += x*x;
      if (i && x * samples[i-1] < 0) crossings++;
      for (var j = 0; j < 5; j++) {
        low[j] += coeff[j] * (x - low[j]);
        var diff = low[j] - prev;
        energy[j] += diff * diff;
        prev = low[j];
      }
      energy[5] += (x-prev)*(x-prev);
      if ((i+1)%hop === 0) { frames.push(Math.sqrt(block/hop)); block = 0; }
    }
    if (!n || total/n < 1e-11) return { silent: true };
    var sum = energy.reduce(function(a,b){ return a+b; },0);
    var features = Array.from(energy, function (v) { return Math.sqrt(v/sum); });
    var rms = Math.sqrt(total/n);
    features.push(crossings/n, rms/peak, Math.log(1+n/rate)*0.12);
    for (var k=0; k<6; k++) {
      var start = Math.floor(k*frames.length/6), end = Math.floor((k+1)*frames.length/6), level=0;
      for (i=start; i<end; i++) level += frames[i];
      features.push(0.14*Math.min(2,level/Math.max(1,end-start)/rms));
    }
    var bpm = null;
    if (frames.length >= 600) {
      var onset = frames.map(function(v,t) { return Math.max(0,v-(frames[t-1] || 0)); });
      var mean = onset.reduce(function(a,b){return a+b;},0)/onset.length;
      var hits = 0;
      for (i=0; i<onset.length; i++) {
        onset[i] = Math.max(0,onset[i]-mean*1.5);
        if (onset[i]>rms*0.15) hits++;
      }
      function corr(lag) {
        var ab=0, aa=0, bb=0;
        for (var t=lag+1; t<onset.length-1; t++) {
          var a=onset[t], b=onset[t-lag];
          ab+=a*b; aa+=a*a; bb+=b*b;
        }
        return ab/Math.sqrt(aa*bb+1e-18);
      }
      // Compare repeated beats at fractional frame intervals. A small window
      // accommodates beat positions that fall between adjacent energy frames.
      var correlations = [];
      function pulse(period) {
        var at = Math.round(period), weight = 0;
        for (var offset=-2; offset<=2; offset++) {
          var pos = at + offset;
          if (correlations[pos] === undefined) correlations[pos] = corr(pos);
          weight += correlations[pos] * Math.max(0, 1 - Math.abs(pos-period)/2);
        }
        return weight;
      }
      var best=0;
      for (var candidate=60; candidate<=200 && hits>=6; candidate++) {
        var lag=60*rate/(hop*candidate);
        var score=pulse(lag)+0.55*pulse(2*lag)+0.35*pulse(3*lag)+0.2*pulse(4*lag);
        // Prefer the fundamental over a lag spanning two identical beats.
        score -= 0.32*pulse(lag/2) + 0.25*pulse(lag/3);
        if (score>best && score>0.52) {
          best=score;
          bpm=candidate;
        }
      }
    }
    return { bpm:bpm, features:features.map(function(v){return +v.toFixed(4);}) };
  }

  function createSoundIndex(changed) {
    var env=O.Env, fs=env.getNodeModule("fs"), cp=env.getNodeModule("child_process");
    var dir=env.getUserDataDir(), file=dir && env.getNodeModule("path").join(dir,"sound-index-v1.json");
    var cache={}, queue=[], pending=new Set(), busy=false, timer, noFfmpeg=false, stopped=false;
    var failed=new Set(), paused=false;
    if (file) {
      try { cache=JSON.parse(fs.readFileSync(file,"utf8")) || {}; } catch(ignore) {}
    }
    function key(a) { return JSON.stringify([a.id,a.path,a.sizeBytes,a.modifiedMs]); }
    function get(a) { return a && cache[key(a)]; }
    function flush() {
      clearTimeout(timer);
      if (file && timer) {
        try { fs.writeFileSync(file+".tmp",JSON.stringify(cache)); fs.renameSync(file+".tmp",file); } catch(ignore) {}
      }
      timer=null;
    }
    function decode(a) {
      var path=O.Paths.toOsNativePath(a.path);
      function fallback() {
        if (!fs) return Promise.reject(new Error("Local audio unavailable"));
        return new Promise(function(resolve,reject){
          fs.stat(path,function(err,st){
            if (err || st.size>32000000 || a.durationSec>300) return reject(new Error("FFmpeg required"));
            fs.readFile(path,function(error,data){
              if(error) return reject(error);
              resolve(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
            });
          });
        }).then(function(data) {
          var ctx=new global.OfflineAudioContext(1,1,11025);
          return ctx.decodeAudioData(data);
        }).then(function(buf){return buf.getChannelData(0).subarray(0,11025*60);});
      }
      if (!cp || noFfmpeg) return fallback();
      return new Promise(function(resolve,reject){
        cp.execFile("ffmpeg",["-nostdin","-v","error","-protocol_whitelist","file,pipe","-i",path,
          "-vn","-t","60","-ac","1","-ar","11025","-f","f32le","pipe:1"],
          {encoding:null,windowsHide:true,timeout:25000,maxBuffer:4000000}, function(err,data){
            if(err || !data.length) {
              if(err && err.code==="ENOENT") noFfmpeg=true;
              return reject(err);
            }
            resolve(new Float32Array(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)));
          });
      }).catch(fallback);
    }
    // One decoder at a time so indexing does not flood the host with processes.
    function pump() {
      if(stopped || paused || busy || !queue.length) return;
      var a=queue.shift(), id=key(a);
      busy=true;
      decode(a).then(describe).then(function(result){
        cache[id]=result;
        if(!timer) timer=setTimeout(flush,30000);
      }).catch(function(){failed.add(id);}).then(function(){
        pending.delete(id); busy=false;
        setTimeout(pump,70);
        changed(a);
      });
    }
    function add(a,first) {
      if(!a || a.mediaType!=="audio" || a.status==="missing" || !fs || !a.path) return;
      var id=key(a);
      if(cache[id] || failed.has(id)) return;
      if(pending.has(id)) {
        if(first) {
          var pos=queue.indexOf(a);
          if(pos>0) queue.unshift(queue.splice(pos,1)[0]);
        }
        return;
      }
      pending.add(id);
      if(first) queue.unshift(a); else queue.push(a);
      pump();
    }
    function similar(a,list) {
      var ref=get(a);
      if(!ref || !ref.features) return [];
      var scores=[];
      list.forEach(function(b){
        if(b.id===a.id || b.mediaType!=="audio" || b.status==="missing") return;
        var other=get(b);
        if(!other || !other.features) return;
        var score=0;
        ref.features.forEach(function(v,i){score+=Math.pow(v-other.features[i],2);});
        if(ref.bpm && other.bpm) score+=Math.pow((ref.bpm-other.bpm)/180,2);
        scores.push({asset:b,score:score});
      });
      return scores.sort(function(x,y){return x.score-y.score;}).slice(0,40).map(function(s){return s.asset;});
    }
    global.addEventListener("beforeunload",function(){stopped=true;flush();});
    return {add:add,get:get,similar:similar,available:!!fs,
      failed:function(a){return failed.has(key(a));},
      pending:function(){return pending.size;},errors:function(){return failed.size;},
      pause:function(value){paused=value;pump();}};
  }
  O.createSoundIndex=createSoundIndex;
})(window);
