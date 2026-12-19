// Build the document-start fixture for the isolated iOS simulator host.
// No injected styles or document replacements. The full production bundle
// is loaded by WebKit and simctl captures the full simulator framebuffer.
import { fixture } from "../sharky-fixture.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const [scene, output] = process.argv.slice(2);
assert.ok(["home","group","contacts","me","appearance","empty","loading","quota","light"].includes(scene));
const { version } = JSON.parse(readFileSync("package.json","utf8"));
const args = { version, group:scene==="group", platform:"ios", review:true };
async function check(name) {
  const send = data => window.webkit.messageHandlers.frameStatus.postMessage(JSON.stringify({name,...data}));
  function fail(error) { send({error:String(error).slice(0,220)}); }
  window.addEventListener("error",event=>fail(event.message));
  const twoFrames = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const query = s => document.querySelector(s);
  async function waitFor(selector) {
    const start=performance.now();
    while(!query(selector)){
      if(performance.now()-start>21000)throw Error("Missing "+selector);
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    return query(selector);
  }
  try {
    if(name==="loading") {
      const mock=window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (cmd,args) => cmd==="get_manager_state" ? new Promise(()=>{}) : mock(cmd,args);
      await waitFor(".sharky-startup");
    } else if(name==="group"){
      await waitFor(".group-error-box");
      await waitFor("#group-chat-input");
    } else {
      await waitFor(".mobile-bottom-nav");
      if(name==="quota"){
        window.__testSnapshot("quotaTones");
        await waitFor(".wx-quota-strip.extra");
      }
      if(["contacts","me","appearance"].includes(name)){
        query('[data-mobile-tab="'+(name==="contacts"?"contacts":"me")+'"]').click();
        await waitFor(name==="contacts"?".qq-section":".me-section");
      }
      if(name==="appearance"){
        query("#settings-btn").click();
        (await waitFor('[data-settings-tab="appearance"]')).click();
        await waitFor('[data-appearance-style="tidal-album"]');
      }
      if(name==="empty"){
        const field=query("#mobile-messages-search");
        field.value="远洋计划";
        field.dispatchEvent(new Event("input",{bubbles:true}));
        await waitFor(".empty-list");
      }
    }
    await document.fonts.ready;
    await Promise.all([...document.images].filter(i=>i.getBoundingClientRect().height>0).map(i=>i.decode().catch(()=>{})));
    await twoFrames();
    await new Promise(resolve=>setTimeout(resolve,520));
    const rect=el=>el.getBoundingClientRect();
    const root=document.documentElement;
    const metrics={viewport:[innerWidth,innerHeight,devicePixelRatio],style:root.dataset.sharkyStyle,theme:root.dataset.theme};
    const bar=query(".mobile-bottom-nav");
    if(metrics.style!=="tidal-album")throw Error("Wrong default appearance");
    if(name==="light" && metrics.theme!=="light")throw Error("Missing light theme");
    if(bar){
      const safe=parseFloat(getComputedStyle(bar).paddingBottom);
      const buttons=[...bar.querySelectorAll("button[data-mobile-tab]")].map(b=>Math.round(rect(b).bottom));
      const water=getComputedStyle(bar,"::after");
      const tide=getComputedStyle(bar,"::before");
      const palette=[...bar.querySelectorAll("[data-mobile-dock-art] > svg")].map(svg=>
        new Set([...svg.querySelectorAll("path")].map(p=>getComputedStyle(p).fill)).size);
      const labelBottom=Math.max(...[...bar.querySelectorAll(".mobile-nav-label")].map(el=>rect(el).bottom));
      Object.assign(metrics,{palette,labelBottom});
      if(palette.some(n=>n<3) || !tide.backgroundImage.includes("tidal-water.svg") ||
         water.animationName!=="none" || innerHeight-labelBottom<parseFloat(water.height)){
        send({...metrics,error:"Missing dock layers or overlapping label"});return;
      }
      const icons=bar.querySelectorAll('[data-mobile-dock-art] > svg[shape-rendering="crispEdges"]').length;
      Object.assign(metrics,{safe,buttons,icons,barEnd:Math.round(rect(bar).bottom),water:water.height});
      if(Math.abs(metrics.barEnd-innerHeight)>1 || icons!==3 || !water.backgroundImage.includes("tidal-water.svg") ||
        water.bottom!=="0px" || buttons.length!==3 || buttons.some(y=>Math.abs(y-innerHeight+safe)>1)){
        send({...metrics,error:"Dock mismatch"});return;
      }
      if(name==="home" && !query('.sharky-preview-wordmark img')?.naturalWidth)throw Error("Missing B");
    }
    if(name==="quota"){
      const fills=[...document.querySelectorAll(".wx-quota-bar i")].slice(0,4);
      const colors=fills.map(el=>getComputedStyle(el).backgroundColor);
      metrics.quota=fills.map(el=>el.style.width);
      if(new Set(colors).size!==4 || metrics.quota.join()!=="18%,92%,100%,50%" ||
         query(".wx-mob-chat-row.is-limited .wx-chat-preview"))throw Error("Mismatched quota state");
    }
    if(name==="group"){
      const rows=[...document.querySelectorAll(".group-composer > :is(.group-workflow-bar,.group-target-chips,.group-input-wrap)")];
      metrics.controls=rows.map(r=>Math.round(rect(r).height));
      metrics.margin=parseFloat(getComputedStyle(query(".group-composer")).marginBottom);
      metrics.sendGap=Math.round(innerHeight-rect(query("#group-send-btn")).bottom);
      if(metrics.sendGap<metrics.margin || metrics.sendGap>metrics.margin+8) {
        send({...metrics,error:"Duplicated or missing bottom space"});return;
      }
      if(rows.length!==3 || rows.some(el=>rect(el).bottom>innerHeight+1)) throw Error("Composer outside screen");
    }
    if(name==="appearance"){
      const panel=query(".settings-tab-body");
      if(panel.scrollWidth>panel.clientWidth+1)throw Error("Settings overflow");
    }
    send({...metrics,ready:true});
  }catch(error){ fail(error); }
}
const preferences='try{localStorage.setItem("maam_language","zh-CN");'+
  (scene==="light"?'localStorage.setItem("sharky_theme_mode","light");':'')+'}catch{}\n';
writeFileSync(output,preferences+'('+fixture.toString()+')('+JSON.stringify(args)+');\n('+check.toString()+')('+JSON.stringify(scene)+');\n');
