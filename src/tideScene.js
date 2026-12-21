// WKWebView custom schemes do not reliably handle media byte ranges.
// Import the active clip on demand and decode the local data URL.
const assets=import.meta.glob('./tide-media/*.mp4',{query:'?inline',import:'default'})
const waveSource='./tide-media/reaction.mp4'
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
function still(){
 const {reduceMotion,perfMode}=document.documentElement.dataset
 return reduced.matches||reduceMotion==='true'||perfMode==='true'
}
const cities={'上海':'Asia/Shanghai','东京':'Asia/Tokyo','丹佛':'America/Denver','伦敦':'Europe/London','纽约':'America/New_York'}
const sceneState={phase:'dusk',weather:'clear',city:'上海'}
function clockText(){return new Intl.DateTimeFormat('en-GB',{timeZone:cities[sceneState.city],hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date())}
const sceneLabels={dawn:'清晨晴空',day:'白天晴空',dusk:'黄昏晴空',night:'夜晚晴空',rain:'雨夜',storm:'雷雨',snow:'雪',fog:'雾'}
const loops={dawn:'./tide-media/dawn.mp4',day:'./tide-media/day.mp4',dusk:'./tide-media/dusk.mp4',night:'./tide-media/night.mp4',rain:'./tide-media/rain.mp4',storm:'./tide-media/storm.mp4',snow:'./tide-media/snow.mp4',fog:'./tide-media/fog.mp4'},currentLoop=()=>sceneState.weather==='clear'?sceneState.phase:sceneState.weather
let disposeScene=()=>{}
function mountPlayer(host){
 let video,fx,timer,slot,src,request,mode,active=true
 const pop=host.querySelector('.pop'),canvas=host.querySelector('.skyline'),ctx=canvas.getContext('2d')
 if(!host.querySelector('.seaGlow'))canvas.insertAdjacentHTML('beforebegin','<canvas class="seaGlow" width="24" height="32"></canvas>')
 const tick=setInterval(()=>{if(!host.isConnected)return;host.querySelector('time').textContent=clockText()},5000)
 const stop=v=>{if(!v)return;v.onended=v.onerror=v.onplaying=v.onloadeddata=null;v.pause();v.removeAttribute('src');v.load();v.remove()}
 let lens,frameID
 function reset(){cancelAnimationFrame(frameID);lens?.remove();lens=null;clearTimeout(timer);stop(fx);fx=null;host.classList.remove('reacting');pop.textContent='';host.removeAttribute('data-mood')}
 function player(cls,url){
 const v=document.createElement('video');v.muted=true;v.playsInline=true;v.className=cls;v.preload='auto';v.disablePictureInPicture=true
 host.insertBefore(v,host.querySelector('.shade'))
 assets[url]().then(src=>{
   if(!active||!v.isConnected)return
   v.src=src
   if(!document.hidden&&!still())
     v.play().catch(()=>{if(video===v)toast('点人物启动视频')})
 }).catch(()=>{if(active)toast('场景加载失败')})
 return v
 }
 function render(v){
 if(!active||!host.isConnected||v!==video||v.readyState<2)return
 const w=canvas.width,h=canvas.height,W=v.videoWidth,H=v.videoHeight
 const [cx,top,end]=({night:[.69,.31,.94],fog:[.78,.34,.925],snow:[.68,.34,.98],dawn:[.70,.38,.934],day:[.64,.16,.925],rain:[.62,.305,.935],storm:[.45,.1,1]})[slot]||[.666,.28,.95]
 if(W/H>1.1)ctx.drawImage(v,0,0,w,h)
 else{
 const width=Math.round(W*h/((end-top)*H)),x=Math.round(.78*w-cx*width),y=top*H,sh=(end-top)*H
 const bg=host.querySelector('.seaGlow')
 bg.getContext('2d').drawImage(v,0,y,W*.28,sh,0,0,24,32)
 ctx.clearRect(0,0,w,h)
 ctx.drawImage(v,0,y,W,sh,x,0,width,h)
 const fade=ctx.createLinearGradient(x,0,x+width,0)
 fade.addColorStop(0,'transparent');fade.addColorStop(.29,'black');fade.addColorStop(.91,'black');fade.addColorStop(1,'transparent')
 ctx.globalCompositeOperation='destination-in';ctx.fillStyle=fade;ctx.fillRect(x,0,width,h);ctx.globalCompositeOperation='source-over'
 }
 }
 function frame(v){
 if(!active||!host.isConnected||v!==video)return
 render(v)
 if(still()||document.hidden)return
 if(v.requestVideoFrameCallback){mode='video';request=v.requestVideoFrameCallback(()=>frame(v))}
 else{mode='raf';request=requestAnimationFrame(()=>frame(v))}
 }
 function clear(){if(mode==='video')video?.cancelVideoFrameCallback?.(request);else cancelAnimationFrame(request);stop(video);video=null}
 const resize=new ResizeObserver(()=>{if(!active||!host.isConnected)return;canvas.width=host.clientWidth*3;canvas.height=host.clientHeight*3;if(video)render(video)})
 resize.observe(host)
 host.route=()=>{
 const key=currentLoop()
 if(slot===key&&src===loops[key])return
 slot=key;src=loops[key];reset();clear()
 host.dataset.slot=key;host.classList.remove('hasLoop')
 const v=video=player('realScene',src);v.loop=true;v.setAttribute('playsinline','');v.defaultMuted=true
 v.onloadeddata=()=>{if(video!==v)return;frame(v);host.classList.add('hasLoop')}
 v.onerror=()=>{if(video===v)toast('视频加载失败，请在场景素材中替换')}

 }
 host.reaction=kind=>{
 reset();host.dataset.mood=kind
 if(video?.paused&&!still())video.play().catch(()=>{})
 if(still())return
 const v=fx=player('gestureSource',waveSource)
 v.playbackRate=[1,.86,1.42][kind]
 v.onplaying=()=>{
 if(v!==fx||lens)return
 lens=document.createElement('canvas')
 lens.className='waveClip'
 lens.width=240;lens.height=316
 host.append(lens)
 const panel=lens.getContext('2d'),stage=document.createElement('canvas')
 stage.width=576;stage.height=284
 const g=stage.getContext('2d',{willReadFrequently:true})
 let last=-1
 function show(){
 if(v!==fx||!lens)return
 if(video.readyState>=2&&v.readyState>=2&&Math.abs(v.currentTime-last)>.026){
 last=v.currentTime
 const W=video.videoWidth,H=video.videoHeight
 const depth={day:.302,storm:.245,dusk:.45,night:.49,rain:.458,dawn:.522,snow:.55,fog:.53}[slot]
 const sw=Math.min(W,H*depth*240/316)
 panel.drawImage(video,(W-sw)*.5,0,sw,H*depth,0,0,240,316)
 g.drawImage(v,0,0)
 const pixels=g.getImageData(0,0,576,284),data=pixels.data
 for(let y=0;y<284;y++)for(let i=y*2304,end=i+1152;i<end;i+=4)data[i+3]=data[i+1152]
 g.putImageData(pixels,0,0)
 panel.drawImage(stage,0,0,288,284,-27,21,300,296)
 }
 frameID=requestAnimationFrame(show)
 }
 show();host.classList.add('reacting')
 }
 v.onended=()=>{if(v===fx)reset()}

 timer=setTimeout(reset,3600)
 }
 disposeScene=()=>{active=false;clearInterval(tick);resize.disconnect();reset();clear();disposeScene=()=>{}}
 host.route()
}
function petEvents(host){
 const hit=host.querySelector('.petHit'),pop=host.querySelector('.pop')
 let hold,last=-Infinity,long,timeout
 function react(kind){
   host.reaction(kind)
   const ex={clear:'差一点就赢啦！',rain:'一起躲雨吧',storm:'哇！打雷了',snow:'暖暖手～',fog:'看见你啦！'}
   pop.textContent=kind===2?'连击 ×2 ★':kind===1?'陪你玩一局 ♥':ex[sceneState.weather]
   clearTimeout(timeout);timeout=setTimeout(()=>pop.textContent='',2700)
 }
 hit.onpointerdown=e=>{long=false;hit.setPointerCapture(e.pointerId);hold=setTimeout(()=>{long=true;react(1)},520)}
 hit.onpointerup=e=>{clearTimeout(hold);if(long)return;const now=performance.now();react(now-last<370?2:0);last=now}
 hit.onpointercancel=()=>clearTimeout(hold)
 hit.oncontextmenu=e=>e.preventDefault()
 hit.onclick=e=>{if(!e.detail&&!e.pointerType)react(0)}
}

function toast(text){const el=document.querySelector('.tide-card .pop');if(el)el.textContent=text}
let retained
export function attachTideScene(){
 const slot=document.querySelector('.tide-card')
 if(!slot){disposeScene();retained=null;return}
 if(retained){
   retained.querySelector('.tide-action').replaceWith(slot.querySelector('.tide-action'))
   slot.replaceWith(retained)
   const movie=retained.querySelector('.realScene')
   if(still())movie?.pause();else movie?.play().catch(()=>{})
   return
 }
 retained=slot
 const menu=slot.querySelector('.tide-options'),trigger=slot.querySelector('.climate')
 function set(key,city){
   if(Object.hasOwn(sceneLabels,key)){
     if(['rain','storm','snow','fog'].includes(key))sceneState.weather=key
     else {sceneState.weather='clear';sceneState.phase=key}
   }
   if(Object.hasOwn(cities,city))sceneState.city=city
   trigger.innerHTML=sceneState.city+' <time>'+clockText()+'</time> · '+sceneLabels[currentLoop()]+' ⌄'
   try{localStorage.setItem('tide-scene',JSON.stringify([currentLoop(),sceneState.city]))}catch{}
   slot.route?.()
 }
 try{const choice=JSON.parse(localStorage.getItem('tide-scene')||'[]');set(choice[0],choice[1])}catch{set()}
 menu.innerHTML=[sceneLabels,cities].map((options,j)=>'<div>'+Object.keys(options).map(k=>'<button type="button" data-choice="'+k+'">'+(j?k:options[k])+'</button>').join('')+'</div>').join('')
 menu.onclick=e=>{const k=e.target.dataset.choice;if(k){set(k,k);menu.hidden=true;trigger.setAttribute('aria-expanded','false')}}
 trigger.onclick=()=>{menu.hidden=!menu.hidden;trigger.setAttribute('aria-expanded',String(!menu.hidden))}
 petEvents(slot)
 mountPlayer(slot)
}
function restart(){if(retained?.isConnected){disposeScene();mountPlayer(retained)}}
document.addEventListener('visibilitychange',restart)
reduced.addEventListener('change',restart)
new MutationObserver(restart).observe(document.documentElement,{attributes:true,attributeFilter:['data-reduce-motion','data-perf-mode']})
