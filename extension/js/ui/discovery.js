(function(global){
  "use strict";
  var O=global.OpenImport;
  function el(id){return document.getElementById(id);}
  function read(key,fallback){
    try {return JSON.parse(localStorage.getItem("openimport."+key)) || fallback;} catch(e){return fallback;}
  }
  function save(key,value){
    try {localStorage.setItem("openimport."+key,JSON.stringify(value));} catch(e){}
  }

  function shortcuts(actions,opts){
    var defaults={}, keys=read("keys",{}), recording=null;
    Object.keys(actions).forEach(function(id){ defaults[id]=actions[id][1]; });
    keys=Object.assign({},defaults,keys);
    function pinned(id){return /^(clip|bin):/.test(id);}
    function register(id){
      var clip=id.indexOf("clip:")===0, ref=id.slice(id.indexOf(":")+1);
      var target=clip ? opts.store.getAsset(ref) : opts.store.getBin(ref);
      if(!target) return;
      actions[id]=[(clip?"Place ":"Open ")+target.name,"Assign",function(){
        if(clip) opts.place(opts.store.getAsset(ref));
        else opts.folder(ref);
      }];
    }
    function bind(id){
      register(id);
      if (!actions[id]) return;
      recording=id;
      draw();
      el("key-hint").textContent="Press a combination with Ctrl or Alt.";
      el("key-hint").scrollIntoView({block:"nearest"});
    }
    el("bind-sound").onclick=function(){bind("clip:"+opts.selected());};
    el("bind-folder").onclick=function(){bind("bin:"+opts.currentBin());};
    function draw(){
      var box=el("key-bindings");
      box.textContent="";
      Object.keys(actions).forEach(function(id){
        var row=document.createElement("div"), btn=document.createElement("button");
        var label=document.createElement("span");
        label.textContent=label.title=actions[id][0];
        row.appendChild(label);
        btn.className="btn btn-secondary btn-xs";
        btn.classList.toggle("is-recording",recording===id);
        btn.setAttribute("aria-label","Change shortcut for "+actions[id][0]);
        btn.textContent=recording===id ? "Press keys…" : keys[id] || "Assign";
        btn.onclick=function(){recording=id;el("key-hint").textContent="";draw();};
        row.appendChild(btn);
        if(pinned(id)){
          var remove=document.createElement("button");
          remove.className="btn btn-quiet btn-xs";
          remove.textContent="×";
          remove.title="Remove "+actions[id][0]+" shortcut";
          remove.onclick=function(){
            delete keys[id];delete actions[id];recording=null;save("keys",keys);draw();
          };
          row.appendChild(remove);
        }
        box.appendChild(row);
        if(recording===id) btn.focus({preventScroll:true});
      });
    }
    draw();
    el("key-reset").onclick=function(){Object.keys(actions).filter(pinned).forEach(function(id){delete actions[id];});keys=Object.assign({},defaults);recording=null;save("keys",keys);el("key-hint").textContent="";draw();};
    function cancelRecording(){
      recording=null;
      Object.keys(actions).filter(pinned).forEach(function(id){if(!keys[id]) delete actions[id];});
      el("key-hint").textContent="";
      draw();
    }
    el("sources-dialog").addEventListener("close",cancelRecording);
    el("settings-nav-strip").addEventListener("click",cancelRecording);
    global.addEventListener("keydown",function(e){
      if(recording && !el("key-settings").getClientRects().length){recording=null;draw();}
      if(!recording && (document.querySelector("dialog[open]") || e.target.isContentEditable ||
        (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !(e.target.id==="sfx-search" && (e.ctrlKey || e.metaKey))))) return;
      var key=e.key.toUpperCase();
      var combo=(e.ctrlKey||e.metaKey?"Ctrl+":"")+(e.altKey?"Alt+":"")+(e.shiftKey?"Shift+":"")+key;
      var owner=Object.keys(actions).find(function(id){return keys[id]===combo;});
      if(!recording && !owner) return;
      e.preventDefault();e.stopImmediatePropagation();
      if(e.repeat) return;
      if(!recording){actions[owner][2]();return;}
      if(key==="ESCAPE"){cancelRecording();return;}
      if(["SHIFT","CONTROL","ALT","META"].indexOf(key)>=0) return;
      var hint=el("key-hint");
      if(!/^([A-Z0-9]|F[1-9]|F1[0-2])$/.test(key) ||
        ["F","I","O","F2","Ctrl+R","Ctrl+L","Ctrl+C","Ctrl+X","Ctrl+V","Ctrl+A","Ctrl+Z","Alt+F4"].indexOf(combo)>=0){
        hint.textContent="Choose another letter, number or function key.";return;
      }
      if(pinned(recording) && !e.ctrlKey && !e.altKey && !e.metaKey){
        hint.textContent="Include Ctrl or Alt.";return;
      }
      if(owner && owner!==recording){hint.textContent="Already assigned to "+actions[owner][0];return;}
      keys[recording]=combo;recording=null;save("keys",keys);hint.textContent="Saved";draw();
    },true);
    return function(){
      Object.keys(keys).filter(pinned).forEach(register);
      draw();
    };
  }

  O.createDiscovery=function(opts){
    var store=opts.store, bridge=opts.bridge, dialog=el("discovery");
    var settings=read("discovery",{}), paths=null, scanning=false, lastScan=0, progressTimer;
    var emptyMessage="";
    var index=O.createSoundIndex(function(a){
      if(dialog.open) progress();
      var filter=opts.filter();
      if(filter && (filter.type==="similar" || filter.type==="tempo")){
        if(!progressTimer) progressTimer=setTimeout(function(){progressTimer=null;opts.refresh();},500);
      }else opts.update(a);
    });
    function selected(){return store.getAsset(opts.selected());}
    function progress(){
      var a=selected(), info=index.get(a);
      el("sound-name").textContent=a && a.mediaType==="audio" ? a.name+(info && info.bpm ? " · "+info.bpm+" BPM":"") : "Select an audio clip";
      el("similar").disabled=!index.available || !a || a.mediaType!=="audio" || a.status==="missing" || settings.auto===false;
      el("sound-progress").textContent=!index.available ? "Local analysis requires the Premiere panel." :
        settings.auto===false ? "Analysis paused" :
        (index.pending() ? index.pending()+" audio files remaining" : "Audio analysis complete")+
        (index.errors() ? " · "+index.errors()+" unreadable. Check FFmpeg or file access." : "");
    }
    function enqueue(){
      if(settings.auto===false || !index.available) return;
      store.getAllAssets().forEach(function(a){index.add(a,false);});
    }
    function scan(force){
      if(scanning || (!force && Date.now()-lastScan<12000)) return;
      lastScan=Date.now();scanning=true;
      el("usage-info").textContent="Checking sequences…";
      bridge.projectUsage().then(function(result){
        scanning=false;
        var old=paths;
        paths=result.ok ? new Set(result.paths.map(O.Paths.normalizePathKey)) : null;
        el("usage-info").textContent=paths ? result.name+" · "+paths.size+(paths.size===1?" source file":" source files") : result.message || "Open a Premiere project.";
        el("used").disabled=el("unused").disabled=!paths;
        if(paths || old) opts.usageChanged();
      });
    }
    function choose(filter){
      if(dialog.open) dialog.close();
      opts.apply(filter);
    }
    function find(){
      var a=selected();
      if(!index.available || settings.auto===false || !a || a.mediaType!=="audio" || a.status==="missing"){
        open();return;
      }
      index.add(a,true);
      choose({type:"similar",id:a.id});
    }
    function used(a){return paths && paths.has(O.Paths.normalizePathKey(a.path));}
    function filterList(list,f){
      var reset=el("discovery-reset");
      reset.hidden=!f;
      if(!f) return list;
      var name, results, empty="";
      if(f.type==="similar"){
        var a=store.getAsset(f.id);
        results=index.similar(a,list);
        name="Similar to "+(a ? a.name : "removed clip");
        if(!a || index.failed(a) || (index.get(a)||{}).silent) empty="This clip has no readable audio.";
        else if(!index.get(a)) empty="Analyzing the selected clip…";
      }else if(f.type==="tempo"){
        name=f.min+"–"+f.max+" BPM";
        results=list.filter(function(a){var data=index.get(a);return data && data.bpm>=f.min && data.bpm<=f.max;});
      }else{
        name=f.type==="used"?"Used in project":"Unused in project";
        results=paths ? list.filter(function(a){return used(a)===(f.type==="used");}) : [];
        if(!paths) empty=scanning?"Checking sequences…":"Project usage unavailable. Refresh in Discovery.";
      }
      var audio=f.type==="tempo" || f.type==="similar";
      if(audio && settings.auto===false) empty="Enable audio analysis in Discovery.";
      else if(audio && index.pending()) name+=" · "+index.pending()+" pending";
      reset.textContent=name+"  ×";
      reset.title=name+" — click to clear";
      if(!results.length) emptyMessage=empty || (audio && index.pending() ? "Analyzing audio…" : "No matching clips.");
      return results;
    }
    function prepareSettings(){
      var sound=selected(), bin=store.getBin(opts.currentBin());
      el("bind-sound").disabled=!sound || sound.mediaType!=="audio" || sound.status==="missing";
      el("bind-folder").disabled=!bin;
      el("bind-folder").title=bin ? "Open "+bin.name : "Open a folder first";
      el("bind-sound").title=sound ? "Place "+sound.name : "Select a sound first";
      el("bind-info").textContent=(sound && sound.mediaType==="audio" ? "Place "+sound.name+" at the playhead. " : "Select a sound to bind it. ")+(bin ? "Open folder "+bin.name+"." : "Open a folder to bind it.");
    }
    function open(){
      progress();scan(false);
      dialog.querySelector(".dialog-body").scrollTop=0;
      if(!dialog.open) dialog.showModal();
    }
    el("show-discovery").checked=settings.showButton!==false;
    el("btn-discover").hidden=!el("show-discovery").checked;
    el("show-discovery").onchange=function(){
      settings.showButton=this.checked;
      el("btn-discover").hidden=!this.checked;
      save("discovery",settings);
    };
    el("btn-discover").onclick=open;
    el("discover-close").onclick=function(){dialog.close();};
    el("similar").onclick=find;
    el("discovery-reset").onclick=function(){choose(null);};
    el("auto-index").checked=settings.auto!==false;
    el("auto-index").onchange=function(){
      settings.auto=this.checked;save("discovery",settings);index.pause(!this.checked);enqueue();progress();opts.refresh();
    };
    el("restore-session").checked=settings.restore!==false;
    el("restore-session").onchange=function(){
      settings.restore=this.checked;save("discovery",settings);if(!this.checked) save("session",null);
    };
    el("tempo-apply").onclick=function(){
      var lo=el("bpm-min"),hi=el("bpm-max");
      hi.setCustomValidity(+hi.value<+lo.value ? "Maximum must be at least the minimum.":"");
      lo.required=hi.required=true;
      if(lo.reportValidity() && hi.reportValidity()) choose({type:"tempo",min:+lo.value,max:+hi.value});
    };
    el("used").disabled=el("unused").disabled=true;
    el("used").onclick=function(){choose({type:"used"});};
    el("unused").onclick=function(){choose({type:"unused"});};
    el("rescan").onclick=function(){scan(true);};
    global.addEventListener("focus",function(){scan(false);});
    var actions=opts.actions;
    actions.tools=["Discovery","Ctrl+D",open];
    actions.similar=["Find similar sounds","Shift+S",find];
    var loadBindings=shortcuts(actions,opts);
    var changeTimer;
    function changed(){clearTimeout(changeTimer);changeTimer=setTimeout(enqueue,350);}
    return {
      prepareSettings:prepareSettings,
      start:function(){loadBindings();enqueue();scan(true);},
      changed:changed,filterList:filterList,emptyMessage:function(){return emptyMessage;},
      rescan:function(){scan(true);},
      visible:function(a){if(settings.auto!==false) index.add(a,true);},
      label:function(a){
        var data=index.get(a);
        return [used(a)?"✓ Used":"",data && data.bpm ? data.bpm+" BPM":""].filter(Boolean).join(" · ");
      },
      session:function(){return settings.restore===false ? null : read("session",null);},
      save:function(value){if(settings.restore!==false) save("session",value);}
    };
  };
})(window);
