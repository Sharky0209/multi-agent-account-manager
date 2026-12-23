// WKWebView custom schemes do not reliably handle media byte ranges.
// Import the active clip on demand and decode the local data URL.
const assets=import.meta.glob('./tide-media/*.mp4',{query:'?inline',import:'default'})
const waveSource='./tide-media/reaction.mp4'
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
function still(){
 const {reduceMotion,perfMode}=document.documentElement.dataset
 return reduced.matches||reduceMotion==='true'||perfMode==='true'
}
import {invoke} from '@tauri-apps/api/core'
const sceneState={phase:'day',weather:'clear',city:'本地'}
let sceneExpires=0
let zone, temperature='',preview='',lastUpdate=0,fetching=false,error=''
function clockText(){return new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date())}
function phase(){
 const h=Number(clockText().slice(0,2))
 return h<5||h>=19?'night':h<8?'dawn':h<17?'day':'dusk'
}
function refreshScene(){
 sceneState.phase=phase()
 const button=retained?.querySelector('.climate')
 if(!button)return
 const time=document.createElement('time')
 time.textContent=clockText()
 const description=fetching?'定位中…':error||temperature||'定位天气'
 button.replaceChildren(sceneState.city+' ',time,' · '+description+' ⌄')
 retained.route?.()
}
async function updateWeather(){
 if(fetching || localStorage.getItem('coast-weather')!=='on')return
 fetching=true
 refreshScene()
 const ctrl=new AbortController()
 try{
  const p=await Promise.race([invoke('coast_location'),new Promise((_,reject)=>setTimeout(reject,35000))])
  if(!Number.isFinite(p.lat)||!Number.isFinite(p.lon))throw Error()
  if(localStorage.getItem('coast-weather')!=='on')return
  sceneState.city=p.city||'当前位置'
  try{new Intl.DateTimeFormat('en-US',{timeZone:p.zone});zone=p.zone}catch{zone=undefined}
  const timer=setTimeout(()=>ctrl.abort(),12000)
  const response=await fetch('https://api.open-meteo.com/v1/forecast?latitude='+p.lat.toFixed(2)+'&longitude='+p.lon.toFixed(2)+'&current=temperature_2m,weather_code&timezone=auto',{signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}).finally(()=>clearTimeout(timer))
  if(!response.ok)throw Error()
  const data=await response.json()
  if(localStorage.getItem('coast-weather')!=='on')return
  const {temperature_2m:t,weather_code:c}=data.current
  if(!Number.isFinite(t)||!Number.isFinite(c))throw Error()
  if(data.timezone){new Intl.DateTimeFormat('en-US',{timeZone:data.timezone});zone=data.timezone}
  sceneState.weather=c>=95?'storm':(c>=71&&c<=77)||c===85||c===86?'snow':c>=51?'rain':c>=45?'fog':'clear'
  temperature=Math.round(t)+'°C '+({storm:'雷雨',rain:'雨',fog:'雾',snow:'雪',clear:c===0?'晴':c===3?'阴':'多云'})[sceneState.weather]
  error=''
 }catch{
  if(localStorage.getItem('coast-weather')==='on'){
   error=sceneState.city==='本地'?'定位失败 · 重试':'天气获取失败'
   temperature='';sceneState.weather='clear'
  }
 }finally{fetching=false;lastUpdate=Date.now();refreshScene()}
}
function syncClock(){
 if(localStorage.getItem('coast-weather')===null)localStorage.setItem('coast-weather','on')
 if(preview&&Date.now()>=sceneExpires)preview=''
 if(document.hidden)return
 if(Date.now()-lastUpdate>900000)void updateWeather()
 refreshScene()
}
const sceneLabels={dawn:'清晨晴空',day:'白天晴空',dusk:'黄昏晴空',night:'夜晚晴空',rain:'雨夜',storm:'雷雨',snow:'雪',fog:'雾'}
const loops={dawn:'./tide-media/dawn.mp4',day:'./tide-media/day.mp4',dusk:'./tide-media/dusk.mp4',night:'./tide-media/night.mp4',rain:'./tide-media/rain.mp4',storm:'./tide-media/storm.mp4',snow:'./tide-media/snow.mp4',fog:'./tide-media/fog.mp4'},currentLoop=()=>preview||(sceneState.weather==='clear'?sceneState.phase:sceneState.weather)
let disposeScene=()=>{}
function mountPlayer(host){
 let video,fx,timer,slot,src,request,mode,active=true
 const pop=host.querySelector('.pop'),canvas=host.querySelector('.skyline'),ctx=canvas.getContext('2d')
 const tick=setInterval(syncClock,15000)
 const stop=v=>{if(!v)return;v.onended=v.onerror=v.onplaying=v.onloadeddata=null;v.pause();v.removeAttribute('src');v.load();v.remove()}
 let lens,frameID
 function reset(){cancelAnimationFrame(frameID);lens?.remove();host.querySelector('.reactionSky')?.remove();lens=null;clearTimeout(timer);stop(fx);fx=null;host.classList.remove('reacting');pop.textContent='';host.removeAttribute('data-mood')}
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
 const [cx,start,end]=({night:[.69,.31,.94],fog:[.78,.34,.925],snow:[.68,.34,.98],dawn:[.70,.38,.934],day:[.64,.16,.925],rain:[.62,.305,.935],storm:[.45,.1,1]})[slot]||[.666,.28,.95]
 if(W/H>1.1)ctx.drawImage(v,0,0,w,h)
 else{
 // Crop above the seated figure, keeping feet on the same baseline.
 const zoom=({night:1.16,fog:1.24,snow:1.31,rain:1.13,dawn:1.04,dusk:1.08})[slot]||1
 const sh=(end-start)*H/zoom,y=end*H-sh
 const width=Math.round(W*h/sh),x=Math.round((slot==="fog" ? .776 : .815)*w-cx*width)
 const gap=w-x-width
 if(gap>0){
   if(slot==='fog'){
     // The question bubble touches the last few columns. Extend with a
     // sky-only strip, never a scaled copy of the icon.
     ctx.drawImage(v,0,y,W*.19,sh,x+width,0,gap,h)
   }else ctx.drawImage(v,W*.953,y,W*.047,sh,x+width,0,gap,h)
 }
 // Preserve the subject 1:1. Extend only the empty skyline of this same frame.
 // Each reflected span shares its edge with the next; keep the nearest one
 // close to source scale, with wider spans behind the text.
 ctx.drawImage(v,0,y,W,sh,x,0,width,h)
 const clear=({dusk:.245,storm:.155,rain:.32,day:.38,fog:.51,snow:.38,dawn:.49,night:.46})[slot]||.41
 const sky=W*clear
 let right=x
 for(let i=0;right>0;i++){
   const span=Math.max(1,Math.round(width*clear*Math.min(2.15,1.05+i*.34)))
   ctx.save()
   ctx.translate(i%2?right-span:right,0)
   if(i%2===0)ctx.scale(-1,1)
   ctx.drawImage(v,0,y,sky,sh,0,0,span,h)
   ctx.restore()
   right-=span
 }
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
 // Keep the moving skyline, excluding the entire subject (including the feet).
 const sky=document.createElement('canvas')
 sky.className='reactionSky'
 sky.setAttribute('aria-hidden','true')
 sky.width=720;sky.height=348
 sky.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
 canvas.after(sky)
 const background=sky.getContext('2d')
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
 background.drawImage(canvas,0,0,Math.floor(canvas.width*.55),canvas.height,0,0,720,348)
 const depth=.18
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
   pop.textContent=kind===2?'连击 ×2 ★':kind===1?'陪你玩一局 ♥':ex[preview||sceneState.weather]||ex.clear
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
 menu.innerHTML='<div>'+Object.keys(sceneLabels).map(k=>'<button type="button" data-choice="'+k+'">'+sceneLabels[k]+'</button>').join('')+'</div><div><button data-choice="auto">实时</button><button data-choice="off">关闭定位</button><button data-choice="coast">海岸观察</button><button data-choice="review">待验收</button><button data-choice="group">群聊</button></div><small>实时天气将约 1 公里精度坐标发给 Open-Meteo。场景切换 1 分钟后恢复实时。</small>'
 menu.onclick=e=>{
   const k=e.target.dataset.choice
   if(!k)return
   menu.hidden=true;trigger.setAttribute('aria-expanded','false')
   if(['coast','review','group'].includes(k)){
     localStorage.setItem('coast-label',k)
     window.dispatchEvent(new Event('coast-label'))
     return
   }
   preview=Object.hasOwn(sceneLabels,k)?k:'';sceneExpires=Date.now()+60000
   if(k==='auto'){localStorage.setItem('coast-weather','on');void updateWeather()}
   if(k==='off'){
     localStorage.setItem('coast-weather','off');temperature=error='';zone=undefined
     sceneState.weather='clear';sceneState.city='本地'
   }
   refreshScene()
 }
 syncClock()
 trigger.onclick=()=>{menu.hidden=!menu.hidden;trigger.setAttribute('aria-expanded',String(!menu.hidden))}
 petEvents(slot)
 mountPlayer(slot)
}
function restart(){if(retained?.isConnected){disposeScene();mountPlayer(retained)}}
document.addEventListener('visibilitychange',()=>{restart();if(retained)syncClock()})
reduced.addEventListener('change',restart)
new MutationObserver(restart).observe(document.documentElement,{attributes:true,attributeFilter:['data-reduce-motion','data-perf-mode']})
