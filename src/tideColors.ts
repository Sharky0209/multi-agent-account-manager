// Cache by image content, not account name. One decode for a long thread.
const hues=new Map<string,Promise<number|null>>();
async function hue(src:string){
 const image=new Image();image.src=src;await image.decode();
 const canvas=document.createElement("canvas");canvas.width=canvas.height=36;
 const ctx=canvas.getContext("2d")!;
 ctx.drawImage(image,0,0,36,36);
 const pixels=ctx.getImageData(0,0,36,36).data;
 const bins=new Float32Array(36);
 for(let i=0;i<pixels.length;i+=4){
   const [r,g,b,a]=pixels.subarray(i,i+4),hi=Math.max(r,g,b),d=hi-Math.min(r,g,b);
   if(a<128||d<30||hi<65)continue;
   const h=60*(hi===r?(g-b)/d:hi===g?(b-r)/d+2:(r-g)/d+4);
   bins[Math.round((h+360)/10)%36]+=d;
 }
 return bins.some(Boolean)?10*bins.indexOf(Math.max(...bins)):null;
}
export function paintIdentities(root:HTMLElement){
 root.querySelectorAll<HTMLElement>('.group-msg.assistant').forEach(row=>{
   const src=row.querySelector<HTMLImageElement>('.group-msg-avatar-btn img')?.src;
   if(!src?.startsWith("data:image/"))return;
   if(!hues.has(src)){
     if(hues.size>=48)hues.delete(hues.keys().next().value!);
     hues.set(src,hue(src));
   }
   void hues.get(src)!.then(h=>{
     if(row.isConnected)row.style.setProperty("--identity",h===null?"#ccd7dc":`hsl(${h} 78% 76%)`);
   }).catch(()=>hues.delete(src));
 });
}
