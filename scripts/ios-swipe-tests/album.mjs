// Build the document-start fixture for the isolated iOS simulator host.
// No injected styles or document replacements. The full production bundle
// is loaded by WebKit and simctl captures the full simulator framebuffer.
import { fixture } from "../sharky-fixture.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const [scene, output] = process.argv.slice(2);
const groupScenes=["group","tasks","relay","mention","commands","search","roster-edit"];
assert.ok(["theater","send","home","work","contacts","me","appearance","empty","loading","quota","light","controls","system","routes","limits","direct","dashboard","warnings","filtered","quick","account","imported","dedicated","roster",...groupScenes].includes(scene));
const { version } = JSON.parse(readFileSync("package.json","utf8"));
const args = { version, group:groupScenes.includes(scene), platform:"ios", review:scene!=="direct" };
async function check(name, isGroup) {
  // Pass through the manager's real theme command to the production helper.
  // The fixture provides IPC only, without choosing colors for the page.
  const original=window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke=(cmd,args)=>{
    if(cmd==="set_app_theme") window.webkit?.messageHandlers?.shellTheme?.postMessage(JSON.stringify(args));
    return original(cmd,args);
  };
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
    } else if(isGroup){
      await waitFor(".group-error-box");
      await waitFor("#group-chat-input");
      if(name==="roster-edit"){
        (await waitFor("#mobile-group-tools-toggle-btn")).click();
        (await waitFor("#group-edit-members-btn")).click();
        await waitFor(".group-previous-members .group-member-option.selected");
        query("#modal-group-name-input").blur();
      }
      if(name==="mention" || name==="commands" || name==="search"){
        const search=name==="search";
        if(name==="commands")window.__testSnapshot("shortcuts");
        if(search)query("#group-search-toggle-btn").click();
        await twoFrames();
        const field=await waitFor(search?"#group-search-input":"#group-chat-input");
        field.value=search?"灯塔":name==="mention"?"@":"/";
        field.dispatchEvent(new Event("input",{bubbles:true}));
        await waitFor(search?".chat-search-count":name==="mention"?"#group-mention-menu img.avatar-photo":'[data-slash-idx="6"]');
        if(search)field.blur();
      }
      if(name==="tasks"){
        query("#group-open-tasks-drawer-btn").click();
        await waitFor(".wx-task-card.status-blocked");
      }
      if(name==="relay"){
        query('[data-workflow-mode="a2a_relay"]').click();
        await waitFor('[data-workflow-mode="a2a_relay"][aria-pressed="true"]');
        query(".sharky-flow-options summary").click();
        (await waitFor('[data-relay-hops="0"]')).click();
        await waitFor('[data-relay-hops="0"][aria-pressed="true"]');
        if(!query(".sharky-flow-options").open) query(".sharky-flow-options summary").click();
      }
    } else {
      await waitFor(".mobile-bottom-nav");
      if(name==="work"){
        (await waitFor('.mobile-bottom-nav [data-mobile-tab="work"]')).click();
        await waitFor('.tide-work .tide-feature');
      }
      if(name==="theater" || name==="send"){const id=name==="send"?"send-choice":"stage-choice";query("[data-chat-filter="+id+"]").click();await waitFor("#"+id+":not([hidden]) button");}
      if(name==="home"){
        await waitFor('.tide-card.hasLoop');
        const clip=query('.realScene');
        const start=clip.currentTime;
        await new Promise(resolve=>setTimeout(resolve,800));
        if(clip.paused || clip.currentTime===start) throw Error("Scene not playing");
      }
      if(name==="roster"){
        (await waitFor("#mobile-quick-menu-btn")).click();
        (await waitFor('#account-actions [data-quick-action="create-group"]')).click();
        const input=await waitFor("#modal-group-name-input");
        input.value="海岸观察 · 第七组";
        input.dispatchEvent(new Event("input",{bubbles:true}));
        input.blur();
        for (const i of [0,4]) query('[data-toggle-group-member][data-member-uuid="sample-'+i+'"]').click();
      }
      if(["quick","account","imported"].includes(name)){
        (await waitFor("#mobile-quick-menu-btn")).click();
        const add=await waitFor('#account-actions [data-quick-add-provider="muse"]');
        if(name!=="quick") {
          add.click();
          await waitFor(".tidal-account-sheet #modal-alias-input");
          if(name==="imported"){
            query('[data-add-mode="batch"]').click();
            const area=await waitFor("#modal-batch-cookie-input");
            area.value="Sea----theme=dark\nReef----theme=light\nDuplicate----theme=light";
            area.dispatchEvent(new Event("input",{bubbles:true}));
            query("#modal-confirm-btn").click();
            await waitFor(".sharky-batch-row.pending");
            window.__testSnapshot("batchChecked");
            await waitFor(".sharky-batch-row.ok");
          }
        }
      }
      if(name==="dedicated"){
        query('[data-mobile-tab="contacts"]').click();
        (await waitFor('[data-rename-uuid="sample-5"]')).click();
        await waitFor(".dedicated-hint");
      }
      if(name==="direct"){
        (await waitFor('[data-switch-uuid="sample-0"]')).click();
        await waitFor("#cue-direct-input");
        await waitFor(".tidal-direct-portrait img");
      }
      const dashboard=["dashboard","warnings","filtered"].includes(name);
      if(name==="quota" || name==="limits" || dashboard){
        window.__testSnapshot("quotaTones");
        await waitFor(".wx-quota-strip.extra");
      }
      const contacts=["contacts","limits","routes"].includes(name);
      if(contacts || dashboard || ["me","appearance","controls"].includes(name)){
        query('[data-mobile-tab="'+(contacts?"contacts":"me")+'"]').click();
        await waitFor(contacts?".qq-section":".me-section");
        if(name==="routes" || name==="limits"){
          await document.fonts.ready;
          const center = name==="routes" ? '.tz-pill[title*="Denver"]' : '.account-row.alert-critical';
          (await waitFor(center)).scrollIntoView({block:"center",behavior:"instant"});
        }
      }
      if(dashboard){
        query("#open-dashboard-btn").click();
        await waitFor(".tidal-dashboard");
        if(name==="warnings"){
          query("#dash-alerts summary").click();
          await waitFor("#dash-alerts[open]");
        }else if(name==="filtered"){
          query('[data-dash-status="alerts"]').click();
          await waitFor('[data-dash-status="alerts"][aria-pressed=true]');
        }
      }
      if(name==="appearance" || name==="controls"){
        query("#settings-btn").click();
        (await waitFor('[data-settings-tab="appearance"]')).click();
        await waitFor('[data-appearance-style="tidal-album"]');
        if(name==="controls"){
          query('[data-appearance-accent="#6d28d9"]').click();
          await waitFor('[data-appearance-accent="#6d28d9"][aria-pressed="true"]');
          query('[data-appearance-theme="light"]').click();
          await waitFor('[data-appearance-theme="light"][aria-pressed="true"]');
          query("#appearance-reduce-motion").click();
          const slider=query("#appearance-blur-slider");
          slider.value="36";
          slider.dispatchEvent(new Event("input",{bubbles:true}));
          const panel=query(".settings-tab-body");
          panel.scrollTop=panel.scrollHeight;
        }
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
    if(["light","controls","routes","filtered","imported"].includes(name) && metrics.theme!=="light")throw Error("Missing light theme");
    if(name==="system" && metrics.theme!==(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light"))
      throw Error("System appearance mismatch");
    if(bar && name!=="direct"){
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
      if(name==="theater" || name==="send"){const id=name==="send"?"send-choice":"stage-choice";query("[data-chat-filter="+id+"]").click();await waitFor("#"+id+":not([hidden]) button");}
      if(name==="home"){
        const mark=query('.mobile-im-title .tide-word');
        if(!mark || !rect(mark).width || mark.textContent!=="Sharky" || rect(mark).right>rect(query('.tide-contacts')).left)throw Error("Missing or overlapping wordmark");
      }
    }
    if(["contacts","limits","routes"].includes(name)){
      const rows=[...document.querySelectorAll(".qq-section .account-row")];
      const group=query(".qq-section .group-row .account-alias");
      const zone=query('.tz-pill[title*="Denver"]');
      const refresh=rows.map(el=>el.querySelector(".sharky-account-refresh button")).filter(Boolean);
      const over=[...document.querySelectorAll(".qq-section-head,.account-header,.account-row,.sharky-account-refresh")].filter(e=>e.scrollWidth>e.clientWidth+1);
      metrics.contacts=[rows.length,Math.round(rect(group).width),Math.min(...refresh.map(b=>Math.round(rect(b).height))),over.length];
      if(rows.length!==10 || rect(group).width<60 || zone.scrollWidth>zone.clientWidth+1 ||
         refresh.length<5 || metrics.contacts[2]<44 || over.length)throw Error("Missing group name or clipped contact controls");
      if(name==="limits"){
        const colors=rows.slice(0,4).map(e=>getComputedStyle(e.querySelector(".quota-val")).color);
        metrics.levels=new Set(colors).size;
        if(metrics.levels!==4)throw Error("Quota levels not distinct");
      }
      if(name==="routes" && (rect(zone).top<0 || rect(zone).bottom>=rect(bar).top ||
         !zone.closest(".account-row").textContent.includes("Set up route")))throw Error("Route not visible");
    }
    if(name==="me"){
      const card=query("#open-account-btn");
      const actions=[card,...document.querySelectorAll(".me-cell")];
      metrics.profile=[actions.length,Math.min(...actions.map(el=>Math.round(rect(el).height)))];
      if(metrics.profile[1]<44 || !card.querySelector(".me-counts") ||
         actions.some(el=>el.scrollWidth>el.clientWidth+1))throw Error("Clipped profile controls");
    }
    if(name==="quota"){
      const fills=[...document.querySelectorAll(".wx-quota-bar i")].slice(0,4);
      const colors=fills.map(el=>getComputedStyle(el).backgroundColor);
      metrics.quota=fills.map(el=>el.style.width);
      if(new Set(colors).size!==4 || metrics.quota.join()!=="18%,92%,100%,50%" ||
         query(".wx-mob-chat-row.is-limited .wx-chat-preview"))throw Error("Mismatched quota state");
    }
    if(name==="tasks"){
      const bar=query("progress.sharky-board-progress");
      const body=query(".wx-drawer-body");
      const controls=[...body.querySelectorAll("[data-task-filter],.wx-task-card select,[data-board-tab]")];
      metrics.tasks=[bar.value,bar.max,rect(bar).height,controls.length];
      metrics.taskWidths=[body.scrollWidth,body.clientWidth];
      const sizes=controls.map(el=>[el.tagName,rect(el).width,rect(el).height]);
      metrics.taskMinimum=[1,2].map(i=>Math.min(...sizes.map(row=>row[i])));
      if(bar.value!==1 || bar.max!==4 || rect(bar).height<3 || body.scrollWidth>body.clientWidth+1 ||
         controls.length!==15 || metrics.taskMinimum.some(value=>value<43.5)){
        metrics.undersized=sizes.filter(([,w,h])=>w<43.5 || h<43.5);
        send({...metrics,error:"Task controls or progress unavailable"});return;
      }
    }
    if(name==="relay"){
      const hops=[...document.querySelectorAll("[data-relay-hops]")];
      metrics.hops=hops.map(el=>el.dataset.relayHops);
      if(metrics.hops.join()!=="1,2,3,4,5,0" || !query(".sharky-flow-options summary").textContent.includes("无限跳") ||
         hops.some(el=>{ const r=rect(el); return r.left<0 || r.top<0 || r.right>innerWidth || r.height<43.5; })){
        send({...metrics,error:"Relay options mismatch"});return;
      }
    }
    if(name==="roster" || name==="roster-edit"){
      const edited=name==="roster-edit";
      const list=query(".group-member-picker");
      const action=query("#modal-confirm-btn");
      const controls=[...query(".tidal-member-sheet").querySelectorAll("button,input")];
      const selected=list.querySelectorAll('[data-toggle-group-member][aria-pressed="true"]');
      const photos=list.querySelectorAll("img.avatar-photo");
      const safe=metrics.safe ?? parseFloat(getComputedStyle(query(".group-composer")).marginBottom);
      metrics.roster=[selected.length, photos.length, Math.min(...controls.map(el=>Math.round(rect(el).height))),
        Math.round(innerHeight-rect(action).bottom), Math.round(rect(list).height)];
      if (selected.length!==(edited?4:2) || photos.length!==(edited?9:8) ||
          [...photos].some(el=>!el.naturalWidth) || metrics.roster[2]<44 || metrics.roster[3]<safe-1 ||
          list.scrollWidth>list.clientWidth+1 || rect(list).bottom>rect(action).top ||
          !query("#group-selection-count").textContent.includes(selected.length+"/30") ||
          !action.contains(document.elementFromPoint(rect(action).left+16,rect(action).top+16)))
        throw Error("Roster count, portrait, touch target or safe area");
    }
    if(name==="quick"){
      const menu=query("#account-actions");
      const items=[...menu.querySelectorAll("button")];
      metrics.quick=[items.length,Math.min(...items.map(el=>Math.round(rect(el).height)))];
      if(metrics.quick[0]<5 || metrics.quick[1]<44 || rect(menu).bottom>innerHeight ||
          rect(menu).top<rect(query("#mobile-quick-menu-btn")).bottom-1 || menu.scrollWidth>menu.clientWidth+1)
        throw Error("Quick account menu bounds");
    }
    if(["account","imported","dedicated"].includes(name)){
      const sheet=query(".tidal-account-sheet");
      const fields=query(".tidal-account-fields");
      const confirm=query("#modal-confirm-btn");
      const inputs=[...sheet.querySelectorAll(".modal-input,textarea,button")];
      const height=Math.min(...inputs.map(el=>Math.round(rect(el).height)));
      metrics.account=[height,Math.round(rect(fields).height),Math.round(innerHeight-rect(confirm).bottom)];
      if(!inputs.length || height<44 || fields.scrollWidth>fields.clientWidth+1 || rect(fields).height<100 ||
          rect(fields).bottom>rect(confirm).top || metrics.account[2]<metrics.safe-1 ||
          !confirm.contains(document.elementFromPoint(rect(confirm).left+12,rect(confirm).top+12)))
        throw Error("Account controls overlap or miss safe area");
      if(name==="imported"){
        const summary=query("#batch-results strong"), text=query("#batch-results").textContent;
        metrics.account.push(sheet.querySelectorAll(".sharky-batch-row").length);
        if(rect(summary).top<rect(fields).top-1 || rect(summary).bottom>rect(fields).bottom+1 ||
          metrics.account[3]!==3 || !text.includes("HTTP 503") || !text.includes("Duplicate") || text.includes("theme="))
          throw Error("Expected three local batch results with status messages");
      }
      if(name==="dedicated" && !sheet.textContent.includes("America/Denver"))throw Error("Missing time zone");
    }
    if(["dashboard","warnings","filtered"].includes(name)){
      const rows=[...document.querySelectorAll(".dash-table tbody tr")];
      const actions=rows.map(el=>el.querySelector('[data-dash-switch-uuid]'));
      const area=query(".dashboard-body");
      const clipped=actions.filter(el=>rect(el).right>innerWidth || rect(el).width<43.5 || rect(el).height<43.5);
      const portraits=rows.filter(el=>el.querySelector(".dash-portrait img")?.naturalWidth);
      const active=rows.filter(el=>rect(el).bottom<=innerHeight && rect(el).top>=rect(area).top);
      metrics.dashboard=[rows.length,portraits.length,active.length,clipped.length,Math.round(rect(area).width)];
      if(rows.length!==(name==="filtered"?4:10) || portraits.length!==rows.length || clipped.length ||
        area.scrollWidth>area.clientWidth+1 || !query(".dash-stale") || !query(".dash-table .wx-quota-strip.limited") ||
        (name==="dashboard" && active.length<4))throw Error("Dashboard row, action or stale status mismatch");
      if(name==="warnings" && (!query("#dash-alerts[open] .dedicated-route") ||
         !query('#dash-alerts [data-refresh-status="sample-1"]')))throw Error("Missing recovery action");
    }
    if(name==="direct"){
      const hero=query(".tidal-direct-portrait img");
      const buttons=[...document.querySelectorAll(".cue-direct-header button")];
      const field=query("#cue-direct-input");
      metrics.direct=[buttons.length,Math.min(...buttons.map(e=>Math.round(rect(e).height))),Math.round(innerHeight-rect(field).bottom)];
      if(!hero.naturalWidth || hero.getAttribute("src")!==query(".group-msg-avatar img.cue-direct-avatar")?.getAttribute("src") ||
        !/日18% 周26%/.test(query(".cue-direct-sub .wx-quota-text-wide").textContent) ||
        !buttons.length || metrics.direct[1]<44 || metrics.direct[2]<0)throw Error("Direct header or composer mismatch");
    }
    if(name==="mention" || name==="commands"){
      const members=name==="mention";
      const panel=query(members?"#group-mention-menu":"#group-slash-menu");
      const rows=[...panel.querySelectorAll(members?"img.avatar-photo":"[data-slash-idx]")];
      metrics.menu=[rows.length,Math.round(rect(panel).top),Math.round(rect(panel).bottom),Math.round(rect(query("#group-chat-input")).top)];
      if(rows.length!==(members?4:7) || (members && rows.some(el=>!el.naturalWidth)) ||
        rect(panel).top<0 || metrics.menu[2]>metrics.menu[3] || panel.scrollWidth>panel.clientWidth+1)
        throw Error("Missing candidates or clipped menu");
    }
    if(name==="search"){
      metrics.matches=document.querySelectorAll(".group-messages .group-msg").length;
      if(metrics.matches!==1 || !query(".chat-search-count[role=status]"))throw Error("Message search mismatch");
    }
    if(isGroup){
      const header=[...document.querySelectorAll(".wx-mob-group-top-row button")];
      metrics.header=header.map(el=>rect(el).height);
      if(!header.length || header.some(el=>rect(el).width<43.5 || rect(el).height<43.5)){
        send({...metrics,error:"Mobile header buttons too small"});return;
      }
      const rows=[...document.querySelectorAll(".group-composer > :is(.group-workflow-bar,.group-target-chips,.group-input-wrap)")];
      metrics.controls=rows.map(r=>Math.round(rect(r).height));
      metrics.margin=parseFloat(getComputedStyle(query(".group-composer")).marginBottom);
      metrics.sendGap=Math.round(innerHeight-rect(query("#group-send-btn")).bottom);
      if(metrics.sendGap<metrics.margin || metrics.sendGap>metrics.margin+8) {
        send({...metrics,error:"Duplicated or missing bottom space"});return;
      }
      if(rows.length!==3 || rows.some(el=>rect(el).bottom>innerHeight+1)) throw Error("Composer outside screen");
    }
    if(name==="appearance" || name==="controls"){
      const panel=query(".settings-tab-body");
      const widgets=[...panel.querySelectorAll("button,input")];
      metrics.controls=[widgets.length,Math.min(...widgets.map(e=>rect(e).width)),Math.min(...widgets.map(e=>rect(e).height))];
      if(panel.scrollWidth>panel.clientWidth+1 || widgets.length<25 || metrics.controls.slice(1).some(n=>n<43.5)){
        metrics.undersized=widgets.filter(e=>rect(e).height<43.5 || rect(e).width<43.5)
          .map(e=>[e.id||e.className,rect(e).width,rect(e).height]);
        send({...metrics,error:"Settings size mismatch"});return;
      }
      if(name==="controls"){
        const blur=query("#appearance-blur-slider"),motion=query("#appearance-reduce-motion");
        if(!motion.checked || rect(motion).bottom>rect(panel).bottom+1 ||
           blur.getAttribute("aria-valuetext")!=="36px" || blur.style.getPropertyValue("--range-fill")!=="60%" ||
           !root.hasAttribute("data-tidal-accent"))throw Error("Settings controls failed");
      }
    }
    send({...metrics,ready:true});
  }catch(error){ fail(error); }
}
const mode=["light","routes","filtered","imported"].includes(scene)?"light":scene==="system"?"system":"dark";
const preferences='try{localStorage.setItem("maam_language","'+(["routes","filtered","imported"].includes(scene)?"en":"zh-CN")+'");'+
  'localStorage.removeItem("sharky_appearance_v1");'+
  'localStorage.setItem("sharky_theme_mode","'+mode+'");}catch{}\n';
writeFileSync(output,preferences+'('+fixture.toString()+')('+JSON.stringify(args)+');\n('+check.toString()+')('+JSON.stringify(scene)+','+args.group+');\n');
