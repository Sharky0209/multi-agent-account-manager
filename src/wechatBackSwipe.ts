/** The modal lives outside #app. Only claim deliberate horizontal drags on
 * content, including list rows, and leave input, zoom and vertical scroll alone. */
export function installWechatBackSwipe(dialog:HTMLDialogElement, canStart:()=>boolean, back:()=>void) {
  type Gesture={id:number;x:number;y:number;target:Element;dx:number};
  let drag:Gesture|undefined;
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  const reset=()=>{
    drag=undefined;
    dialog.style.removeProperty("transform");
    dialog.classList.remove("wx-swiping");
  };
  dialog.addEventListener("touchstart",e=>{
    reset();
    if(e.touches.length!==1 || !canStart() || !(e.target instanceof Element) ||
      e.target.closest("input,textarea,select,label,summary,a,[contenteditable],button:not(.wx-open),.wx-large,.wx-replies") ||
      window.getSelection()?.type==="Range")return;
    const t=e.touches[0];
    drag={id:t.identifier,x:t.clientX,y:t.clientY,target:e.target,dx:0};
  },{capture:true,passive:true});
  dialog.addEventListener("touchmove",e=>{
    const p=drag,t=e.touches[0];
    if(!p)return;
    if(e.touches.length!==1||t.identifier!==p.id||!p.target.isConnected||!canStart())return reset();
    const dx=t.clientX-p.x,dy=Math.abs(t.clientY-p.y);
    if(!p.dx){
      if(Math.max(Math.abs(dx),dy)<9)return;
      if(dx<dy*.65||!e.cancelable||window.getSelection()?.type==="Range")return reset();
    }
    if(e.cancelable)e.preventDefault();
    p.dx=Math.max(0,dx);
    if(!reduced.matches){
      dialog.classList.add("wx-swiping");
      dialog.style.transform="translate3d("+Math.min(p.dx*.65,150)+"px,0,0)";
    }
  },{capture:true,passive:false});
  dialog.addEventListener("touchcancel",reset,true);
  dialog.addEventListener("touchend",e=>{
    const p=drag,t=e.changedTouches[0];
    reset();
    if(!p?.dx||!p.target.isConnected||e.touches.length||!t||t.identifier!==p.id||!canStart())return;
    if(e.cancelable)e.preventDefault();
    if(t.clientX-p.x < Math.max(Math.min(dialog.clientWidth*.2,80),Math.abs(t.clientY-p.y)*.6))return;
    back();
  },{capture:true,passive:false});
}
