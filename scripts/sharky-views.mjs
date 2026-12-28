import assert from "node:assert/strict";

// An overlay can still respond to programmatic changes when its last
// controls have been pushed below the viewport. Check real hit targets.
async function verifyTaskDrawer(chat) {
  const toggle = chat.locator("#group-open-tasks-drawer-btn");
  const stage = chat.locator(".group-messages");
  const before = await stage.boundingBox();
  await toggle.click();
  const overlay = chat.locator(".sharky-board-overlay");
  await overlay.waitFor();
  const sizes = await overlay.evaluate(panel => {
    const touch=parseFloat(getComputedStyle(panel).getPropertyValue("--s-touch"));
    const tooSmall=[...panel.querySelectorAll(".wx-drawer-close,[data-task-filter],.wx-task-card select,.wx-task-card-ops button,[data-board-tab]")].filter(el=>{
      const rect = el.getBoundingClientRect();
      return rect.width<touch-0.5 || rect.height<touch-0.5;
    });
    const meter=panel.querySelector("progress");
    return { undersized:tooSmall.map(el=>el.className),
      meter:[meter.value,meter.max,meter.offsetHeight>0 && meter.offsetWidth>0] };
  });
  assert.deepEqual(sizes,{undersized:[],meter:[1,4,true]});
  const dimensions = await overlay.evaluate(panel => {
    const shell = panel.parentElement.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    const body = panel.querySelector(".wx-drawer-body");
    body.scrollTop = body.scrollHeight;
    const last = body.querySelector(".wx-drawer-actions button:last-child");
    const b = last.getBoundingClientRect();
    return {
      fits: rect.top === shell.top && rect.bottom === shell.bottom,
      canScroll: body.scrollTop > 0,
      lastVisible: b.bottom <= shell.bottom && last.contains(document.elementFromPoint(b.x + b.width/2, b.y + b.height/2)),
      noOverflow: body.scrollWidth <= body.clientWidth + 1,
    };
  });
  assert.deepEqual(dimensions, { fits: true, canScroll: true, lastVisible: true, noOverflow: true });
  assert.deepEqual(await stage.boundingBox(), before, "drawer must leave the chat layout intact");
  await overlay.locator('[data-task-filter="blocked"]').click();
  await overlay.locator('[data-task-filter="blocked"][aria-pressed="true"]').waitFor();
  assert.equal(await overlay.locator(".wx-task-card").count(),1);
  assert.equal(await overlay.locator(".wx-task-card.status-blocked").count(),1);
  await overlay.locator('[data-task-filter="all"]').click();
  await overlay.locator('[data-task-filter="all"][aria-pressed="true"]').waitFor();
  assert.equal(await overlay.locator(".wx-task-card").count(),4);
  await overlay.locator("#desktop-drawer-close-btn").click();
  await overlay.waitFor({ state: "detached" });
  assert.deepEqual(await stage.boundingBox(), before);
}

async function verifySavedSkin(open, platform) {
  const page = await open(platform, false, 390, 844);
  const key = "sharky_appearance_v1";
  const reload = async () => {
    await page.reload();
    await page.locator(".mobile-bottom-nav").waitFor();
    return page.evaluate(() => document.documentElement.dataset.sharkyStyle);
  };
  assert.equal(new URL(page.url()).searchParams.has("sharky-ui-preview"), false);
  // v0.9.7 wrote classic implicitly on an unrelated settings change.
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    style: "classic", accent: "#2468ab", density: "compact", reduceMotion: true,
  })), key);
  assert.equal(await reload(), "tidal-album");
  const select = async style => {
    await page.locator('[data-mobile-tab="me"]').click();
    const cta = page.locator(".me-login-cta");
    if (style === "classic") {
      assert.equal(await cta.count(),0);
      assert.ok(await page.locator(".tide-device").isVisible());
    } else {
      assert.equal(await cta.evaluate(el=>getComputedStyle(el).color),"rgb(4, 20, 33)");
    }
    await page.locator("#settings-btn").click();
    await page.locator('[data-settings-tab="appearance"]').click();
    await page.locator('[data-appearance-style="' + style + '"]').click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.sharkyStyle), style);
    const saved = JSON.parse(await page.evaluate(key => localStorage.getItem(key),key));
    assert.deepEqual([saved.style, saved.accent, saved.density, saved.reduceMotion],
      [style,"#2468ab","compact",true]);
    assert.equal(await reload(),style);
    assert.equal(await page.locator('[data-mobile-dock-art] > svg[shape-rendering="crispEdges"]').count(),
      style === "classic" ? 0 : 3);
    const visible = await page.locator(".mobile-im-header-actions .ghost-icon-btn").evaluateAll(buttons =>
      buttons.map(b=>[...b.querySelectorAll("svg")].filter(svg=>svg.getBoundingClientRect().width>0)
        .map(svg=>svg.classList.contains("tidal-action"))));
    assert.deepEqual(visible,[[style==="tidal-album"],[style==="tidal-album"]]);
  };
  await select("classic");
  await select("tidal-album");
  await page.evaluate(key => localStorage.setItem(key, "{broken"),key);
  assert.equal(await reload(),"tidal-album");
  await page.close();
}

// Override env(safe-area-inset-*) at the browser level. Injected styles can
// hide a duplicated inset applied to both inner padding and outer margins.
async function verifyInsets(open) {
  for (const [width,height,top,bottom,side] of [[390,844,47,34,0],[844,390,0,21,47],[320,568,20,0,0]]) {
    for (const group of [false,true]) {
      const page = await open("ios",group,width,height,true);
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setSafeAreaInsetsOverride",{insets:{top,bottom,left:side,right:side}});
      const result = await page.evaluate(()=>{
        const rect = s=>document.querySelector(s).getBoundingClientRect();
        const send = document.querySelector("#group-send-btn");
        const gap = ()=>Math.round(innerHeight-rect(send?"#group-send-btn":".mobile-bottom-nav button[data-mobile-tab]").bottom);
        const bounds = {top:rect(".wx-mob-group-header,.wx-mob-header").top,
          left:rect(".mobile-chat-back-btn,.mobile-im-title").left, gap:gap()};
        if (send) {
          document.documentElement.classList.add("ios-kb-open");
          bounds.keyboard = gap();
        } else bounds.end = rect(".mobile-bottom-nav").bottom;
        return bounds;
      });
      assert.equal(result.top,top);
      assert.ok(result.left>=side);
      if (group) {
        assert.equal(result.gap,Math.max(bottom,10)+6);
        assert.ok(result.keyboard>=4 && result.keyboard<=8,JSON.stringify(result));
      } else {
        assert.equal(result.gap,bottom);
        assert.equal(result.end,height);
      }
      await page.close();
    }
  }
}

// Use a real viewport, not an extra overlay that can conceal the last row.
// Only the two insets are simulated. The tested layout and controls ship.
async function verifyContactsAndProfile(open, platform) {
  const page=await open(platform,false,390,844,true);
  const widths=[320,360,375,390,430,768];
  const touch=platform==="android"?48:44;
  for(const language of ["zh-CN","en"]){
    if(language==="en"){
      await page.evaluate(()=>{
        localStorage.setItem("maam_language","en");
        localStorage.setItem("sharky_theme_mode","light");
      });
      await page.reload();
    }
    if (language === "zh-CN") {
      await page.locator('.mobile-bottom-nav [data-mobile-tab="work"]').tap();
      await page.locator('[data-screen="work"] .mobile-im-header [data-tide-open="contacts"]').tap();
      await page.locator('[data-screen="contacts"] #mobile-contact-search').waitFor();
    } else {
      await page.locator('[data-mobile-tab="contacts"]').click();
    }
    await page.locator('.qq-section .account-row').first().waitFor();
    const first=page.locator('button.qq-section-title').first();
    await first.press("Enter");
    assert.equal(await first.getAttribute("aria-expanded"),"false");
    assert.equal(await page.locator('.qq-group-item').count(),0);
    assert.ok(await first.evaluate(el=>document.activeElement===el));
    await first.press("Space");
    assert.equal(await first.getAttribute("aria-expanded"),"true");
    await page.evaluate(()=>window.__testSnapshot("quotaTones"));
    await page.locator(".account-row.alert-extra").first().waitFor();
    for(const width of widths){
      await page.setViewportSize({width,height:812});
      const problems=await page.evaluate(min=>{
        const all=s=>[...document.querySelectorAll(s)],box=el=>el.getBoundingClientRect();
        const issues=[];
        const fails=(s,check)=>all(s).filter(check).forEach(el=>issues.push(el.className));
        fails(".qq-section-head,.account-header,.account-row,.account-alias-row,.row-ops,.sharky-account-refresh,.group-row-top,.tz-pill",
          el=>el.scrollWidth>el.clientWidth+1);
        // A flex child can collapse to zero without causing any parent overflow.
        fails(".qq-section .account-alias",el=>box(el).width<60 || box(el).height<14 || el.scrollHeight>el.clientHeight+1);
        fails(".qq-section .neo-more",el=>box(el).height<44 || box(el).width<44);
        fails(".qq-section .row-ops [data-remove-uuid],.qq-group-item [data-delete-group-id]",()=>true);
        fails(".qq-head-add-btn,.sharky-account-refresh button,button.qq-section-title",
          el=>box(el).height<min-.5 || box(el).width<min-.5);
        const fills=all(".account-row .quota-bar-fill").slice(0,4);
        if(new Set(fills.map(el=>getComputedStyle(el).backgroundColor)).size!==4)issues.push("quota palette");
        return issues;
      },touch);
      assert.deepEqual(problems,[],language+" contacts at "+width+"px");
    }
    const search=page.locator("#mobile-contact-search");
    await search.fill("Everest");
    await page.locator('.tz-pill[title*="Denver"]').waitFor();
    assert.equal(await page.locator(".qq-section .account-row").count(),1);
    assert.ok(await page.locator(".account-row .sharky-account-refresh button").first().isVisible());
    await page.locator("#mobile-contact-search-clear").click();
    await page.locator(".qq-group-item").first().waitFor();
    await page.locator('[data-mobile-tab="me"]').click();
    await page.locator(".tide-device").waitFor();
    assert.equal(await page.locator(".me-login-cta").count(),0);
    for(const width of widths){
      await page.setViewportSize({width,height:812});
      const clipped=await page.locator(".me-cell,.me-profile-card,.me-profile-sub,.me-cell-label").evaluateAll(
        (all,min)=>all.filter(el=>el.scrollWidth>el.clientWidth+1 ||
          (el.matches("button") && el.getBoundingClientRect().height<min-.5)).map(el=>el.className),touch);
      assert.deepEqual(clipped,[],language+" profile at "+width+"px");
    }
    await page.locator('[data-mobile-tab="messages"]').click();
  }
  await page.close();
  console.log(JSON.stringify({suite:"contacts and profile",platform,widths,languages:2,touch}));
}

async function verifyChatMenus(open,shot,platform) {
  // Use real input, pan-safe taps and keyboard navigation. The fixture supplies
  // only local accounts and messages. No commands reach an external service.
  const widths=[320,390,844];
  const touch=platform==="android"?48:44;
  for(const group of [true,false]){
    const type=group?"group":"direct";
    const page=await open(platform,group,390,844,group);
    if(!group){
      await page.locator('[data-switch-uuid="sample-0"]').first().tap();
      const portrait=page.locator(".tidal-direct-portrait img");
      await portrait.waitFor();
      assert.equal(await portrait.getAttribute("src"),await page.locator(".group-msg-avatar img.cue-direct-avatar").first().getAttribute("src"));
      const quota=page.locator(".cue-direct-sub .wx-quota-text-wide");
      assert.match(await quota.innerText(),/日18% 周26%/);
      assert.ok(await page.locator(".cue-direct-sub .wx-quota-reset").isVisible());
    }
    const editor=page.locator(group?"#group-chat-input":"#cue-direct-input");
    await editor.waitFor();
    await page.locator("#"+type+"-search-toggle-btn").tap();
    const find=page.locator("#"+type+"-search-input");
    await find.fill(group?"灯塔":"相机");
    await page.locator('.chat-search-count[role="status"]').waitFor();
    assert.equal(await page.locator(".group-messages .group-msg").count(),1);
    await shot(page,"tidal-"+type+"-find");
    await find.fill("<潮汐> & ...");
    await page.locator(".group-empty-chat").waitFor();
    assert.match(await page.locator(".group-empty-desc").innerText(),/<潮汐> &/);
    await page.locator("#"+type+"-search-clear-btn").tap();
    assert.equal(await find.count(),0);
    assert.ok(await page.locator(".group-messages .group-msg").count()>1);
    await page.evaluate(()=>window.__testSnapshot("shortcuts"));
    // Both popovers must stay in the reduced visual viewport while composing.
    for(const width of widths){
      const height=width===844?390:812;
      await page.setViewportSize({width,height});
      await editor.fill("/");
      if(width===320){
        await page.evaluate(()=>{
          Object.defineProperty(visualViewport,"height",{value:349,configurable:true});
          Object.defineProperty(visualViewport,"offsetTop",{value:8,configurable:true});
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await page.locator("html.sharky-typing").waitFor();
      }
      const menu=page.locator("#"+type+"-slash-menu");
      await menu.waitFor();
      assert.equal(await menu.locator("[data-slash-idx]").count(),7);
      if(width===390){
        await editor.evaluate(el=>{
          el.blur();
          el.focus({preventScroll:true});
          el.dispatchEvent(new Event("input",{bubbles:true}));
        });
        // Cross the old 120ms blur deadline, not just the animation frame.
        await page.waitForTimeout(160);
        assert.ok(await menu.isVisible(),"Reopened list was dismissed by an earlier blur");
      }
      await editor.press("ArrowUp");
      const last=menu.locator('[data-slash-idx="6"].active');
      await last.waitFor();
      await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1)
        .map(a=>a.finished.catch(()=>{}))));
      const bad=await last.evaluate((el,min)=>{
        const box=e=>e.getBoundingClientRect();
        const row=box(el), panel=box(el.closest(".slash-menu")),view=visualViewport;
        const targets=document.querySelectorAll(".group-input-row button,.cue-direct-header button,.slash-menu:not([hidden]) button");
        const small=[...targets].filter(e=>box(e).height<min-.5||box(e).width<min-.5).map(e=>e.id||e.className);
        const hit=document.elementFromPoint(row.left+row.width/2,row.top+row.height/2);
        if(!el.contains(hit))small.push("obscured choice");
        if(panel.top<view.offsetTop-1 || panel.bottom>view.height+view.offsetTop ||
          panel.left<0 || panel.right>innerWidth || row.bottom>panel.bottom+1 || row.top<panel.top-1)small.push("viewport");
        if([...document.querySelectorAll(".cue-direct-header,.group-input-row,.slash-menu:not([hidden])")].some(e=>e.scrollWidth>e.clientWidth+1))
          small.push("overflow");
        return small;
      },touch);
      assert.deepEqual(bad,[],type+" "+width+" missing touch targets: "+bad);
      if(width===390)await shot(page,"tidal-"+type+"-commands");
      assert.equal(await menu.locator(".tidal-insert-hint b").innerText(),"7/7");
      if(width===320)await last.tap();
      else if(width===844){
        await last.focus();
        await page.waitForTimeout(160);
        await last.press("Enter"); // click without a preceding mouse event
      } else await editor.press("Enter");
      assert.equal(await editor.inputValue(),"对照目标与结果，说明偏差和下次行动。");
      assert.ok(await menu.isHidden());
      if(group){
        await editor.fill("@");
        const candidates=page.locator("#group-mention-menu");
        await candidates.waitFor();
        assert.equal(await candidates.locator("img.avatar-photo").count(),4);
        if(width===390)await shot(page,"tidal-mentions");
        await editor.fill("@鲸");
        const only=candidates.locator("[data-mention-idx]");
        assert.equal(await only.count(),1);
        const expected=await page.evaluate(()=>window.__reviewRows[8].avatar);
        assert.equal(await only.locator("img").getAttribute("src"),expected);
        if(width===844)await only.evaluate(el=>el.click());
        else await only.tap();
        assert.match(await editor.inputValue(),/^@.*鲸歌 /);
      }
      await editor.fill("");
      if(width===320){
        await page.evaluate(()=>{
          document.activeElement?.blur();
          delete visualViewport.height;
          delete visualViewport.offsetTop;
          visualViewport.dispatchEvent(new Event("resize"));
        });
        await page.locator("html.sharky-typing").waitFor({state:"detached"});
      }
    }
    assert.equal(await page.evaluate(()=>window.__sharkyCalls.filter(c=>c.cmd.startsWith("send_")).length),0);
    await page.close();
  }
  console.log(JSON.stringify({suite:"conversation controls",platform,widths,touch,templates:7,members:4}));
}

async function verifyDashboard(open,shot,platform) {
  const touch=platform==="android"?48:44;
  const sizes=[[320,665],[360,744],[390,844],[430,932],[768,1024],[844,390]];
  for(const locale of ["zh-CN","en"]){
    const p=await open(platform,false,390,844,true);
    if(locale==="en"){
      await p.evaluate(()=>{
        localStorage.setItem("maam_language","en");
        localStorage.setItem("sharky_theme_mode","light");
      });
      await p.reload();
      await p.locator(".mobile-bottom-nav").waitFor();
    }
    await p.evaluate(()=>window.__testSnapshot("quotaTones"));
    await p.locator('[data-mobile-tab="me"]').tap();
    await p.locator('#open-dashboard-btn').tap();
    const root=p.locator(".tidal-dashboard");
    await root.waitFor();
    const title=root.locator(".dash-head-row .modal-title");
    if(locale==="en") assert.match(await title.innerText(),/Quota/);
    const body=root.locator(".dashboard-body");
    const rows=root.locator(".dash-table tbody tr");
    assert.equal(await rows.count(),10);
    assert.equal(await rows.locator("img.avatar-photo").count(),10);
    assert.equal(await rows.locator(".wx-quota-strip.limited").count(),1);
    assert.equal(await rows.locator(".wx-quota-strip.extra").count(),1);
    assert.equal(await rows.locator(".dash-stale").count(),1);
    assert.equal(await rows.nth(2).locator(".wx-quota-bar i").evaluate(e=>e.style.width),"100%");
    assert.doesNotMatch(await rows.nth(2).innerText(),/96%/);
    assert.equal(await rows.nth(5).locator(".wx-quota-strip").count(),0);
    const avatar=await p.evaluate(()=>window.__reviewRows[5].avatar);
    assert.equal(await rows.nth(5).locator(".avatar-photo").getAttribute("src"),avatar);
    const alertBox=root.locator("#dash-alerts");
    const summary=alertBox.locator("summary");
    if(locale==="zh-CN")await shot(p,"tidal-dashboard");
    await summary.tap();
    await root.locator("#dash-alerts[open]").waitFor();
    const route=alertBox.locator('[data-rename-uuid="sample-5"]');
    if(locale==="en")assert.match(await route.innerText(),/Set up route/i);
    for(const [width,height] of sizes){
      await p.setViewportSize({width,height});
      await p.evaluate(()=>document.fonts.ready);
      const errors=await root.evaluate((host,touch)=>{
        const bad=[],rect=el=>el.getBoundingClientRect();
        for (const el of host.querySelectorAll(".modal-card,.dashboard-body,.dash-table-wrap,tr,.dash-head-row,.dash-alerts-list,.dash-alert-item,.dash-ops-cell,summary,.dash-filter-group:first-child")){
          if (el.scrollWidth>el.clientWidth+1)bad.push([el.className,el.scrollWidth,el.clientWidth]);
        }
        for(const ctl of host.querySelectorAll("button,summary")){
          const b=rect(ctl);
          if (b.height<touch-.5 || b.width<touch-.5)bad.push(["touch",ctl.id||ctl.className,b.width,b.height]);
        }
        const c=host.querySelector("#modal-cancel-btn");
        if(rect(c).right>innerWidth || rect(c).top<0)bad.push(["close"]);
        const h=host.querySelector(".dash-head-row");
        if(rect(h).bottom>rect(host.querySelector(".dashboard-body")).top+1)bad.push(["header overlap"]);
        return bad;
      },touch);
      assert.deepEqual(errors,[],locale+" "+width+" dashboard bounds: "+JSON.stringify(errors.slice(0,5)));
    }
    await p.setViewportSize({width:390,height:844});
    if(locale==="zh-CN")await shot(p,"tidal-dashboard-alerts");
    await summary.tap();
    await root.locator('[data-dash-status="alerts"]').tap();
    assert.equal(await rows.count(),4);
    await root.locator('[data-dash-provider="hark"]').tap();
    assert.equal(await rows.count(),0);
    await root.locator(".dash-table-wrap .modal-hint").waitFor();
    await root.locator('[data-dash-provider="muse"]').tap();
    assert.equal(await rows.count(),3);
    await root.locator('[data-dash-status="available"]').tap();
    assert.equal(await rows.count(),4);
    await root.locator('[data-dash-provider="all"]').tap();
    await root.locator('[data-dash-status="all"]').tap();
    await body.evaluate(el=>el.scrollTop=el.scrollHeight);
    const hit=await rows.last().locator("[data-dash-switch-uuid]").evaluate(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    });
    assert.ok(hit,"bottom row must be reachable");
    // Reject exactly one quota refresh. Rendering the failure must allow a retry.
    await p.evaluate(()=>{
      const ipc=window.__TAURI_INTERNALS__, original=ipc.invoke;
      ipc.invoke=(cmd,args)=>{
        if(cmd!=="trigger_quota_sync")return original(cmd,args);
        ipc.invoke=original;
        return Promise.reject("HTTP 503");
      };
    });
    await root.locator("#dash-refresh-all-btn").tap();
    await root.locator(".dash-error").waitFor();
    assert.match(await root.locator(".dash-error").innerText(),/503/);
    assert.ok(await root.locator(".dash-error").evaluate(e=>e.getBoundingClientRect().top>=0 &&
      e.getBoundingClientRect().bottom<innerHeight),"Error hidden after scroll");
    await body.evaluate(el=>el.scrollTop=0);
    await summary.tap();
    await alertBox.locator('[data-refresh-status="sample-1"]').tap();
    await root.locator(".dash-error").waitFor({state:"detached"});
    assert.equal(await p.evaluate(()=>window.__sharkyCalls.filter(c=>c.cmd==="trigger_quota_sync").at(-1).args.account.uuid),"sample-1");
    await root.locator("#dash-refresh-all-btn").tap();
    await root.locator(".dash-stale").waitFor({state:"detached"});
    await root.locator("#dash-refresh-all-btn[aria-busy=false]").waitFor();
    await root.locator("#dash-alerts[open]").waitFor();
    await p.setViewportSize({width:320,height:665});
    await p.evaluate(()=>window.__testSnapshot("longDashboard"));
    await rows.first().locator(".dash-status-pill.warn").waitFor({state:"attached"});
    assert.equal(await rows.first().locator(".wx-quota-strip").count(),0);
    assert.equal(await rows.nth(4).locator(".dash-cookie-pill.expired").count(),1);
    assert.equal(await body.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    await route.tap();
    await p.locator("#modal-alias-input").waitFor();
    assert.match(await p.locator("#modal-alias-input").inputValue(),/Everest/);
    assert.match(await p.locator(".modal-card").innerText(),/America\/Denver/);
    assert.equal(await p.evaluate(()=>window.__sharkyCalls.filter(c=>/remove_account|send_|switch_account|rename_account/.test(c.cmd)).length),0);
    await p.close();
  }
  console.log(JSON.stringify({suite:"dashboard",platform,widths:sizes.map(([w])=>w),languages:2,touch,refreshRetry:true}));
}

export async function verifyMobileViews(open, shot, platform) {
  await verifySavedSkin(open,platform);
  await verifyContactsAndProfile(open,platform);
  await verifyChatMenus(open,shot,platform);
  await verifyDashboard(open,shot,platform);
  await verifyAccountSheet(open,shot,platform);
  await verifyGroupPicker(open,shot,platform);
  await verifyNarrowRelay(open,shot,platform);
  if (platform==="ios") await verifyInsets(open);
  await verifyTidalUI(open,shot,platform);
  for (const [width, height, bottom] of [[390,844,34],[360,760,0],[768,1024,20],[844,390,21]]) {
    const page = await open(platform, false, width, height, true);
    await page.addStyleTag({content: `
      :root { --nav-safe-bottom: ${bottom}px; --preview-safe-top:${width===390?52:0}px; }
      :root[data-platform=ios] #app .wx-mobile {padding-top:${bottom ? 52 : 0}px;}`});
    for (const tab of ["messages", "contacts", "me"]) {
      if (tab !== "messages") await page.locator(`[data-mobile-tab="${tab}"]`).click();
      const view = page.locator(".mobile-im-scroll");
      await view.first().waitFor();
      await page.evaluate(() => Promise.all(document.getAnimations().filter(
        a => a.effect?.getTiming().iterations === 1).map(a => a.finished.catch(()=>{}))));
      if (width === 390) await shot(page, "review-" + tab);
      const dock = await page.evaluate(() => {
        const n = document.querySelector(".mobile-bottom-nav");
        const water = getComputedStyle(n,"::after");
        const tide = getComputedStyle(n,"::before");
        const still = matchMedia("(prefers-reduced-motion:reduce)").matches ||
          document.documentElement.matches('[data-reduce-motion="true"],[data-perf-mode="true"]');
        const art = [...n.querySelectorAll("[data-mobile-dock-art] > svg")];
        const labelBottom = Math.max(...[...n.querySelectorAll(".mobile-nav-label")].map(el=>el.getBoundingClientRect().bottom));
        const b = [...n.querySelectorAll("button[data-mobile-tab]")].map(el=>el.getBoundingClientRect());
        return {
          style:document.documentElement.dataset.sharkyStyle,
          pixel:n.querySelectorAll('[data-mobile-dock-art] > svg[shape-rendering="crispEdges"]').length,
          palette:art.map(svg=>new Set([...svg.querySelectorAll('path')].map(el=>getComputedStyle(el).fill)).size),
          surface:innerHeight-labelBottom-parseFloat(water.height),
          tide:parseFloat(tide.borderRadius)>=20 && parseFloat(tide.bottom)>=0 &&
            tide.pointerEvents==="none" && tide.animationName==="none" &&
            water.animationName===(still ? "none" : "sharky-rolling-tide"),
          water:water.backgroundImage.includes("tidal-water.svg") && parseFloat(water.height)>0 &&
            water.bottom === "0px" && water.pointerEvents === "none",
          bottom:b.map(r=>Math.round(r.bottom)), height:b.map(r=>Math.round(r.height)),
        };
      });
      assert.equal(dock.style,"tidal-album");
      assert.equal(dock.pixel,3);
      assert.equal(dock.water,true);
      assert.equal(dock.tide,true);
      assert.ok(dock.surface>=0 && dock.palette.every((count,i)=>i===1 ? count===1 : count>=3),JSON.stringify(dock));
      assert.deepEqual(dock.bottom,Array(3).fill(height-bottom));
      assert.deepEqual(dock.height,Array(3).fill(platform === "android" ? 48 : width>height ? 44 : 46));
      if (tab === "messages") {
        assert.equal(await page.locator('.mobile-im-title img[src$="wordmark-b.svg"]').count(),1);
      }
      const result = await page.evaluate(() => {
        const nav = document.querySelector(".mobile-bottom-nav");
        const scroll = document.querySelector(".mobile-im-scroll");
        const b = nav.getBoundingClientRect();
        scroll.scrollTop = scroll.scrollHeight;
        const item = scroll.lastElementChild?.getBoundingClientRect();
        const y = innerHeight - 1;
        return [Math.round(b.bottom), b.top, scroll.getBoundingClientRect().bottom, item?.bottom || 0,
          [1,innerWidth*.5,innerWidth-1].every(x => nav.contains(document.elementFromPoint(x,y))),
          nav.scrollWidth <= nav.clientWidth + 1, getComputedStyle(nav).paddingBottom];
      });
      assert.equal(result[0], height);
      assert.ok(Math.abs(result[1]-result[2])<1 && result[3]<=result[1]+1, JSON.stringify({tab,result}));
      assert.deepEqual(result.slice(4),[true,true,bottom+"px"]);
    }
    await page.close();
  }
  const chat = await open(platform,true,390,844,true);
  await chat.addStyleTag({content:":root[data-platform=ios] #app .wx-mobile{padding-top:52px} :root[data-platform=ios] #app .wx-mobile .group-composer{margin-bottom:34px}"});
  await chat.locator(".group-messages").evaluate(node => {node.scrollTop = node.scrollHeight;});
  await chat.locator(".group-auth-card").waitFor();
  await shot(chat, "review-group");
  const strip = chat.locator("[data-members-for]");
  const expectEdges = (left,right) => chat.waitForFunction(([left,right]) => {
    const el=document.querySelector("[data-members-for]");
    return el && el.hasAttribute("data-more-left")===left && el.hasAttribute("data-more-right")===right;
  },[left,right], {timeout:2500});
  await expectEdges(false,true);
  await strip.evaluate(el=>{ el.scrollLeft=el.scrollWidth; });
  await expectEdges(true,false);
  const lastMember=strip.locator("[data-group-target-uuid]").last();
  await lastMember.click();
  assert.equal(await lastMember.getAttribute("aria-pressed"),"true");
  await expectEdges(true,false);
  await chat.evaluate(()=>window.__testSnapshot("done"));
  await expectEdges(true,false);
  await strip.evaluate(el=>{ el.scrollLeft=0; });
  await expectEdges(false,true);
  await strip.locator("[data-group-target=all]").click();
  assert.equal(await strip.locator("[data-group-target=all]").getAttribute("aria-pressed"),"true");
  for (const width of [320,360,390,768]) {
    await chat.setViewportSize({width,height:844});
    const bad = await chat.locator(".group-auth-card,.group-error-box,.group-error-ops,.group-bubble,.group-input-row").evaluateAll(
      nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth]));
    assert.deepEqual(bad,[], "overflow at "+width+" "+JSON.stringify(bad));
    const aligned = await chat.locator(".group-input-row > :is(button,.composer-input-box)").evaluateAll(nodes =>
      nodes.map(el=>Math.round(el.getBoundingClientRect().height)));
    assert.deepEqual(aligned,Array(5).fill(platform==="android"?48:44));
    const touch = platform==="android"?48:44;
    const metrics=await chat.evaluate(touch=>{
      const undersized=[...document.querySelectorAll(".wx-mob-group-top-row button,.target-category-badge,.group-target-chip,.group-input-row button")].filter(el=>{
        const r=el.getBoundingClientRect();
        return r.width>0 && (r.width<touch-.5 || r.height<touch-.5);
      });
      const input=document.querySelector("#group-chat-input");
      const stage=document.querySelector(".group-messages");
      return [undersized.map(el=>el.id||el.className),input.scrollHeight<=input.clientHeight+1,
        parseFloat(getComputedStyle(input).fontSize)>=16,stage.clientHeight>0];
    },touch);
    assert.deepEqual(metrics,[[],true,true,true], "Group touch, placeholder or stage at "+width+" "+JSON.stringify(metrics));
    await verifyTaskDrawer(chat);
  }
  await chat.locator("#group-open-tasks-drawer-btn").click();
  await chat.locator('[data-board-tab="templates"]').click();
  const modal = chat.locator(".group-knowledge-modal-card");
  await modal.waitFor();
  assert.ok(await modal.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
  }), "the template editor must open in front of the task drawer");
  await chat.close();
}

// Check the same mobile shell without the presentation flag, including fields
// kept small for density. A snapshot must never restart a page transition.
async function verifyAppearanceControls(page,platform) {
  await page.setViewportSize({width:320,height:640});
  const last=page.locator(".settings-tabs [data-settings-tab]").last();
  await last.click();
  assert.equal(await last.evaluate(el=>{
    const r=el.getBoundingClientRect(),rail=el.parentElement.getBoundingClientRect();
    return el.getAttribute("aria-selected")==="true" && r.left>=rail.left-1 && r.right<=rail.right+1;
  }),true,"Selected settings tab disappeared after render");
  await page.locator('[data-settings-tab="appearance"]').click();
  const motion=page.locator("#appearance-reduce-motion");
  await motion.check();
  await page.locator("#appearance-perf-mode").check();
  await page.locator("#appearance-blur-slider").evaluate(e=>{
    e.value="36";e.dispatchEvent(new Event("input",{bubbles:true}));
  });
  assert.deepEqual(await page.locator("#appearance-blur-slider").evaluate(e=>[
    e.style.getPropertyValue("--range-fill"),e.getAttribute("aria-valuetext")
  ]),["60%","36px"]);
  await page.locator('[data-ui-zoom-preset="90"]').click();
  assert.equal(await page.locator("#modal-ui-zoom-slider").getAttribute("aria-valuetext"),"90%");
  await page.locator("#modal-ui-zoom-reset-btn").click();
  assert.equal(await page.locator('[data-ui-zoom-preset="100"]').getAttribute("aria-pressed"),"true");
  await page.locator('[data-appearance-accent="#6d28d9"]').click();
  const states=await page.evaluate(()=>{
    const report=[];
    const input=document.querySelector("#appearance-custom-accent");
    const save=document.querySelector("#modal-confirm-btn");
    const values=[...document.querySelectorAll("[data-appearance-accent]")].slice(1).map(e=>e.dataset.appearanceAccent);
    for(const hex of [...values,"#000000","#ffffff","#777777","#757575"]){
      input.value=hex;input.dispatchEvent(new Event("input",{bubbles:true}));
      const style=getComputedStyle(save);
      const channel=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
      const luminance=channel.map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
        .reduce((a,n,i)=>a+n*[.2126,.7152,.0722][i],0);
      const contrast=style.color==="rgb(0, 0, 0)"?(luminance+.05)/.05:1.05/(luminance+.05);
      report.push(style.backgroundColor==="rgb("+channel.join(", ")+")" &&
        ["rgb(0, 0, 0)","rgb(255, 255, 255)"].includes(style.color) && contrast>=4.5 &&
        document.querySelector(".tidal-swatch-value").textContent===hex.toUpperCase() &&
        document.querySelectorAll('[data-appearance-accent][aria-pressed="true"]').length===Number(values.includes(hex)));
    }
    return report;
  });
  assert.deepEqual(states,Array(11).fill(true),platform+" custom color contrast");
  await page.locator('[data-appearance-accent="#42d2e9"]').click();
  assert.equal(await page.evaluate(()=>document.documentElement.hasAttribute("data-tidal-accent")),false);
  for (const [mode,dark] of [["light",false],["dark",true],["system",false]]) {
    if(mode==="system")await page.emulateMedia({colorScheme:"light"});
    await page.locator('.appearance-section [data-appearance-theme="'+mode+'"]').click();
    await page.waitForFunction(([mode,dark])=>{
      const call=window.__sharkyCalls.filter(c=>c.cmd==="set_app_theme").at(-1);
      return call?.args.mode===mode && call.args.effectiveDark===dark &&
        document.documentElement.dataset.theme===(dark?"dark":"light");
    },[mode,dark],{timeout:2000});
  }
  await page.emulateMedia({colorScheme:"dark"});
  await page.waitForFunction(()=>document.documentElement.dataset.theme==="dark",undefined,{timeout:2000});
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem("sharky_appearance_v1")));
  assert.deepEqual([saved.accent,saved.glassBlurPx,saved.reduceMotion,saved.performanceMode],["#42d2e9",36,true,true]);
}

async function verifyTidalUI(open, shot, platform) {
  const p = await open(platform,false,393,852,true);
  const first = p.locator(".wx-mob-chat-row[data-switch-uuid='sample-0']");
  const pin = first.locator(".wx-pin-btn");
  assert.equal(await pin.getAttribute("aria-pressed"),"false");
  assert.equal(await pin.innerText(),"···");
  assert.ok(await pin.evaluate(b=>{
    const a=b.getBoundingClientRect();
    const grip=b.closest(".wx-mob-chat-row").querySelector(".mob-drag-handle").getBoundingClientRect();
    return a.width>=44 && a.height>=44 && a.right<=grip.left+1 &&
      b.contains(document.elementFromPoint(a.x+a.width/2,a.y+a.height/2));
  }));
  await pin.click();
  assert.equal(await pin.getAttribute("aria-pressed"),"false");
  await p.locator("dialog.neo-actions > button").click();
  await p.locator("[data-chat-pinned='1'] .wx-pin-btn[aria-pressed='true']").waitFor();
  assert.equal(await p.evaluate(()=>window.__sharkyCalls.some(c=>c.cmd==="switch_account")),false);
  await shot(p,"tidal-pinned");
  await pin.click();
  await p.locator(".wx-mob-chat-row[data-switch-uuid='sample-0'][data-chat-pinned='0']").waitFor();
  for (const width of [320,360,390,430]) {
    await p.setViewportSize({width,height:812});
    const result = await p.evaluate(()=>{
      const one=s=>document.querySelector(s);
      const rect=s=>one(s).getBoundingClientRect();
      const reset=one(".wx-mob-chat-row .wx-quota-reset");
      const alias=one(".wx-mob-chat-row[data-switch-uuid='sample-5'] .wx-chat-name");
      return [alias.scrollWidth<=alias.clientWidth+1,
        rect(".sharky-preview-wordmark").right<=rect(".mobile-sort-btn").left,
        rect(".mobile-plus-btn").right<=innerWidth, reset.scrollWidth<=reset.clientWidth+1,
        document.documentElement.scrollWidth<=innerWidth];
    });
    assert.ok(result.every(Boolean), "Home overflow "+width+" "+JSON.stringify(result));
  }
  // Bring the last filter into view. Clicking it must not switch accounts or
  // scroll the whole page, including when an active filter grows in width.
  await p.setViewportSize({width:320,height:680});
  for (const reduce of [false,true]) {
    await p.emulateMedia({reducedMotion:reduce?"reduce":"no-preference"});
    for (const id of ["dot","all"]) {
      const movement=await p.evaluate(id=>{
        const get=s=>document.querySelector(".wx-chat-filter-bar.is-mobile "+s);
        const pill=get('[data-chat-filter="'+id+'"]');
        const rail=pill.parentElement;
        rail.scrollLeft=id==="dot"?rail.scrollWidth:0;
        const wasVisible=get(".tidal-filter-light").getBoundingClientRect();
        const limit=rail.getBoundingClientRect();
        pill.click();
        const active=get(".wx-chat-filter-pill.active");
        const b=active.getBoundingClientRect();
        const light=active.querySelector(".tidal-filter-light");
        return [active.dataset.chatFilter,b.left>=limit.left-1 && b.right<=limit.right+1,
          light.getAnimations().length, wasVisible.left<=limit.right && wasVisible.right>=limit.left,scrollY];
      },id);
      assert.deepEqual(movement,[id,true,reduce||!movement[3]?0:1,movement[3],0]);
    }
  }
  assert.equal(await p.evaluate(()=>window.__sharkyCalls.some(c=>c.cmd==="switch_account")),false);
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.setViewportSize({width:393,height:852});
  await p.evaluate(()=>window.__testSnapshot("quotaTones"));
  await p.locator(".wx-quota-strip.extra").waitFor();
  const bars = await p.locator(".wx-quota-bar i").evaluateAll(items=>items.slice(0,4).map(bar=>{
    const style=getComputedStyle(bar);
    return [bar.style.width,style.backgroundColor,style.backgroundImage];
  }));
  assert.deepEqual(bars.map(x=>x[0]),["18%","92%","100%","50%"]);
  assert.equal(new Set(bars.map(x=>x[1])).size,4);
  assert.match(bars[0][2],/gradient/);
  assert.ok(bars.slice(1).every(x=>x[2]==="none"));
  const limited=p.locator(".wx-mob-chat-row.is-limited");
  assert.equal(await limited.locator(".wx-chat-preview").count(),0);
  assert.equal(await limited.locator(".wx-quota-reset").count(),1);
  assert.ok(await limited.locator(".wx-presence-dot").getAttribute("aria-label"));
  await shot(p,"tidal-quota");
  await p.locator('[data-mobile-tab="contacts"]').click();
  const fills=await p.locator(".quota-bar-fill").evaluateAll(items=>items.slice(0,4).map(el=>getComputedStyle(el).backgroundColor));
  assert.deepEqual(fills,bars.map(x=>x[1]));
  await p.locator('[data-mobile-tab="messages"]').click();
  await p.locator("#coast-search").click();
  await p.locator("#mobile-messages-search").fill("远洋计划");
  await p.locator(".empty-list").waitFor();
  assert.ok(await p.locator(".empty-icon-circle").evaluate(e=>getComputedStyle(e).backgroundImage.includes("tidal-fin.svg")));
  await shot(p,"tidal-empty");
  await p.locator("#mobile-messages-search-clear").click();
  await p.locator(".wx-mob-chat-row").first().waitFor();
  await p.locator('[data-mobile-tab="me"]').click();
  await p.locator("#settings-btn").click();
  await shot(p,"tidal-general");
  for (const tab of ["general","appearance"]) {
    await p.locator('[data-settings-tab="'+tab+'"]').click();
    for (const width of [320,360,375,393,430,768]) {
      await p.setViewportSize({width,height:812});
      const problems=await p.locator(".settings-tab-body,.appearance-seg,.appearance-seg-btn").evaluateAll(list=>
        list.filter(el=>el.scrollWidth>el.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
      assert.deepEqual(problems,[],tab+" horizontal overflow at "+width+": "+JSON.stringify(problems));
      if(tab==="appearance"){
        const buttons=await p.locator(".appearance-section :is(button,input),.settings-modal-card .modal-footer button")
          .evaluateAll((list,touch)=>list.filter(el=>{
            const r=el.getBoundingClientRect();
            return r.width<touch-.5 || r.height<touch-.5;
          }).map(e=>e.id||e.className),platform==="android"?48:44);
        assert.deepEqual(buttons,[],"Small appearance controls at "+width);
        if([320,393].includes(width))await shot(p,"tidal-settings-"+width);
      }
    }
  }
  await verifyAppearanceControls(p,platform);
  for (const reduce of ["reduceMotion","performanceMode"]) {
    await p.evaluate(key=>localStorage.setItem("sharky_appearance_v1",JSON.stringify({[key]:true})),reduce);
    await p.reload();
    await p.locator('[data-mobile-tab="contacts"]').click();
    assert.deepEqual(await p.evaluate(()=>{
      const nav=document.querySelector(".mobile-bottom-nav");
      return [getComputedStyle(nav,"::after").animationName, getComputedStyle(nav,"::before").animationName,
        document.querySelector(".mobile-im-body").getAnimations().length,
        document.querySelector(".mobile-nav-item.active .mobile-nav-icon").getAnimations().length];
    }),["none","none",0,0],reduce);
  }
  await p.evaluate(()=>localStorage.setItem("maam_language","en"));
  await p.reload();
  await p.locator(".wx-quota-reset").first().waitFor();
  for (const width of [320,360,375,390,402,430]) {
    await p.setViewportSize({width,height:812});
    const clipped=await p.evaluate(()=>{
      const nodes=document.querySelectorAll(".mobile-im-title,.mobile-sort-btn,.wx-quota-reset,.wx-quota-text,.mobile-nav-label");
      return [...nodes].filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+1).map(el=>el.className);
    });
    assert.deepEqual(clipped,[],"English labels at "+width+" "+clipped);
  }
  await p.close();
  console.log(JSON.stringify({suite:"tidal-album mobile",platform,pin:"independent",homeWidths:4,
    englishWidths:6,settingsWidths:6,accentCases:11,themeModes:3,motionModes:2,quotaStates:4}));
}

// All account input is synthetic (local theme preferences). The browser has
// no real credentials and the IPC observer must see no writes on invalid input.
async function verifyAccountSheet(open,shot,platform) {
  const touch=platform==="android"?48:44;
  const page=await open(platform,false,390,844,true);
  const sizes=[[320,665],[360,744],[390,844],[430,932],[768,1024],[844,390]];
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const check=async (kind,keyboard=false)=>{
    const errors=await page.evaluate(({kind,touch,keyboard})=>{
      const issues=[];
      const root=document.querySelector(kind==="quick"?".mobile-quick-menu":".tidal-account-sheet");
      const rect=n=>n.getBoundingClientRect();
      const v=window.visualViewport;
      const top=keyboard?v.offsetTop:0,end=keyboard?v.height+top:innerHeight;
      const within=n=>rect(n).top>=top-1 && rect(n).bottom<=end+1 && rect(n).left>=-1 && rect(n).right<=innerWidth+1;
      if(!root || !within(root))return [["sheet",rect(root).toJSON(),top,end]];
      for(const item of [root,...root.querySelectorAll(".tidal-account-fields,.modal-footer,.settings-tabs,.cookie-import-section,.sharky-batch-row,.mobile-quick-item")]){
        if(item.scrollWidth>item.clientWidth+1)issues.push([item.className,item.scrollWidth,item.clientWidth]);
      }
      for(const el of root.querySelectorAll('button:not([hidden]),.modal-input,textarea')){
        const r=rect(el);
        if(!r.width || !r.height)continue;
        if(r.width<touch-.5 || r.height<touch-.5)issues.push(["size",el.id||el.className,r.width,r.height]);
      }
      for(const el of root.querySelectorAll(".modal-footer button,.settings-tabs button")){
        const r=rect(el);
        if(!within(el) || !el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))issues.push(["button",el.id||el.className,r.y,r.height]);
      }
      if(kind!=="quick"){
        const panel=root.querySelector(".tidal-account-fields");
        const confirm=root.querySelector("#modal-confirm-btn");
        if(rect(panel).height<72 || rect(panel).bottom>rect(confirm).top)issues.push(["scroll space",rect(panel).height]);
        if(keyboard){
          const cursor=rect(document.activeElement);
          if(cursor.top<rect(panel).top-1 && cursor.bottom>rect(panel).bottom+1)issues.push(["field taller than available area",cursor.height]);
          if(cursor.top>=rect(panel).bottom || cursor.bottom<=rect(panel).top)issues.push(["lost focus"]);
        }
      }
      return issues;
    },{kind,touch,keyboard});
    assert.deepEqual(errors,[],kind+" "+page.viewportSize().width+" "+JSON.stringify(errors.slice(0,3)));
  };
  const plus=page.locator("#mobile-quick-menu-btn");
  await plus.focus();
  await page.keyboard.press("Enter");
  await page.locator(".mobile-quick-item:focus").waitFor();
  await page.keyboard.press("End");
  assert.ok(await page.locator('[data-quick-action="sync"]').evaluate(el=>el===document.activeElement));
  await page.keyboard.press("Escape");
  await page.locator("#account-actions").waitFor({state:"detached"});
  assert.equal(await plus.getAttribute("aria-expanded"),"false");
  for(const locale of ["zh-CN","en"]){
    await page.evaluate(lang=>{localStorage.setItem("maam_language",lang);localStorage.setItem("sharky_theme_mode",lang==="en"?"light":"dark");},locale);
    await page.reload();
    await plus.tap();
    await page.locator("#account-actions").waitFor();
    await page.evaluate(()=>Promise.all(document.querySelector("#account-actions").getAnimations().map(a=>a.finished)));
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height});
      await settle();
      await check("quick");
      const last=page.locator("#account-actions .mobile-quick-item").last();
      await last.scrollIntoViewIfNeeded();
      assert.equal(await last.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));}),true);
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator('#account-actions [data-quick-add-provider="muse"]').tap();
    await page.locator(".tidal-account-sheet").waitFor();
    await page.evaluate(()=>Promise.all(document.querySelector(".tidal-account-sheet").getAnimations().map(a=>a.finished)));
    for(const mode of ["single","batch"]){
      await page.locator('[data-add-mode="'+mode+'"]').tap();
      await page.locator('[data-add-mode="'+mode+'"][aria-pressed="true"]').waitFor();
      for(const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        await settle();
        await check(mode);
      }
      await page.setViewportSize({width:320,height:665});
      if(mode==="single"){
        const zone=page.locator("#modal-timezone-input");
        const utc=page.locator('[data-timezone-preset="UTC"]');
        await utc.tap();
        assert.equal(await zone.inputValue(),"UTC");
        assert.equal(await utc.getAttribute("aria-pressed"),"true");
        await zone.fill("Asia/Shanghai");
        assert.equal(await page.locator('[data-timezone-preset="Asia/Shanghai"]').getAttribute("aria-pressed"),"true");
      }
    }
    const area=page.locator("#modal-batch-cookie-input");
    await area.fill("海面----theme=dark");
    await page.evaluate(()=>{
      Object.defineProperty(visualViewport,"height",{value:339,configurable:true});
      Object.defineProperty(visualViewport,"offsetTop",{value:8,configurable:true});
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await page.locator("html.ios-kb-open").waitFor();
    await settle();
    await check("keyboard",true);
    assert.equal(await area.inputValue(),"海面----theme=dark");
    await page.evaluate(()=>{
      document.activeElement.blur();
      delete visualViewport.height;delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await page.locator("html.ios-kb-open").waitFor({state:"detached"});
    const entries=Array.from({length:101},(_,idx)=>"Test "+idx+"----theme=sample-"+idx);
    await area.fill(entries.join("\n"));
    await page.locator("#modal-confirm-btn").tap();
    await page.locator("#modal-error-box").waitFor();
    assert.match(await page.locator("#modal-error-box").innerText(),/100/);
    assert.equal(await page.evaluate(()=>window.__sharkyCalls.filter(c=>c.cmd==="batch_import_accounts").length),0);
    await area.fill(entries.slice(0,100).join("\n"));
    await page.locator("#modal-confirm-btn").tap();
    await page.locator("#batch-results .sharky-batch-row").first().waitFor();
    assert.equal(await page.locator(".sharky-batch-row").count(),100);
    await check("results");
    const rows=page.locator("#batch-results");
    assert.doesNotMatch(await rows.innerText(),/theme=sample/);
    const last=rows.locator(".sharky-batch-row").last();
    await last.scrollIntoViewIfNeeded();
    assert.ok(await last.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector(".tidal-account-fields").getBoundingClientRect().bottom+1));
    await area.focus();
    await page.evaluate(()=>window.__testSnapshot("batchChecked"));
    await rows.locator(".sharky-batch-row.error").first().waitFor();
    if(locale==="en")assert.match(await rows.innerText(),/quota request returned HTTP 503/);
    assert.ok(await area.evaluate(el=>document.activeElement===el));
    await page.locator("#modal-confirm-btn").tap();
    await page.locator(".tidal-account-sheet").waitFor({state:"detached"});
    await page.locator('[data-mobile-tab="contacts"]').tap();
    await page.locator('.account-row[data-switch-uuid="sample-5"] .neo-more').first().tap();
    await page.locator('.neo-actions[open] [data-rename-uuid="sample-5"]').tap();
    await page.locator(".dedicated-hint").waitFor();
    await page.evaluate(()=>Promise.all(document.querySelector(".tidal-account-sheet").getAnimations().map(a=>a.finished)));
    assert.match(await page.locator(".tidal-account-sheet").innerText(),/America\/Denver/);
    for(const [width,height] of sizes) {
      await page.setViewportSize({width,height});
      await settle();
      await check("rename");
      if(width===390&&locale==="zh-CN")await shot(page,"tidal-account-rename");
    }
    await page.locator("#modal-cancel-btn").tap();
    assert.equal(await page.evaluate(()=>window.__sharkyCalls.filter(c=>/remove_account|clear_account|rename_account|test_proxy/.test(c.cmd)).length),0);
  }
  await page.close();
  console.log(JSON.stringify({suite:"account sheet",platform,touch,widths:sizes.map(([w])=>w),max:100,tooMany:101}));
}

// The modal must never contain an invisible selection. Exercise the real
// manager controls and check the exact keys at the offline IPC boundary.
async function verifyGroupPicker(open, shot, platform) {
  const touch = platform==="ios" ? 44 : 48;
  const sizes=[[320,665],[360,744],[390,844],[430,932],[768,1024],[844,390]];
  const page=await open(platform,false,390,844,true);
  const show=async p=>{
    await p.locator(".tidal-member-sheet").waitFor();
    await p.evaluate(()=>Promise.all(document.querySelector(".tidal-member-sheet").getAnimations().map(a=>a.finished)));
  };
  const create=async()=>{
    await page.locator("#mobile-quick-menu-btn").tap();
    await page.locator('[data-quick-action="create-group"]').tap();
    await show(page);
  };
  const check=async(p,keyboard=false)=>{
    const problems=await p.evaluate(async ({touch,keyboard})=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const issues=[];
      const root=document.querySelector(".tidal-member-sheet");
      const rect=e=>e.getBoundingClientRect(), vv=visualViewport;
      const low=keyboard?vv.offsetTop:0, high=keyboard?low+vv.height:innerHeight;
      const list=root.querySelector(".group-member-picker");
      const bar=rect(root.querySelector(".modal-footer"));
      if (rect(list).height<touch || rect(list).bottom>bar.top+1) issues.push(["list",rect(list).height]);
      for (const el of [root,list,root.querySelector(".group-picker-head-row"),root.querySelector(".modal-footer")]){
        if(el.scrollWidth>el.clientWidth+1 || rect(el).top<low-1 || rect(el).bottom>high+1)
          issues.push([el.className,el.scrollWidth,el.clientWidth,rect(el).y,rect(el).bottom,low,high]);
      }
      for(const el of root.querySelectorAll("button,input")){
        const b=rect(el);
        if(b.width<touch-.5 || b.height<touch-.5) issues.push(["size",el.id||el.className,b.width,b.height]);
        if(list.contains(el)) continue;
        if(!el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))issues.push(["covered",el.id]);
      }
      const selected=root.querySelectorAll('[data-toggle-group-member][aria-pressed="true"]');
      if(!root.querySelector("#group-selection-count").textContent.includes(selected.length+"/30") ||
         root.querySelector("#modal-confirm-btn").disabled!==(selected.length===0)) issues.push(["count",selected.length]);
      return issues;
    },{touch,keyboard});
    assert.deepEqual(problems,[],p.viewportSize().width+" "+JSON.stringify(problems.slice(0,3)));
  };
  const option=(p,id)=>p.locator('[data-toggle-group-member][data-member-uuid="'+id+'"]');
  const name=page.locator("#modal-group-name-input");
  const submit=page.locator("#modal-confirm-btn");
  for (const lang of ["zh-CN","en"]){
    await page.evaluate(l=>{localStorage.setItem("maam_language",l);localStorage.setItem("sharky_theme_mode",l==="en"?"light":"dark")},lang);
    await page.reload();
    await create();
    assert.equal(await page.locator(".group-member-picker img.avatar-photo").count(),8);
    assert.equal(await option(page,"sample-5").count()+await option(page,"sample-7").count(),0);
    await check(page);
    await name.fill("海岸观察 · 第七组");
    if(platform==="ios" && lang==="zh-CN"){
      await page.evaluate(()=>{
        Object.defineProperty(visualViewport,"height",{value:339,configurable:true});
        Object.defineProperty(visualViewport,"offsetTop",{value:8,configurable:true});
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await page.locator("html.ios-kb-open").waitFor();
      await check(page,true);
      assert.ok(await name.evaluate(e=>e===document.activeElement));
      await page.evaluate(()=>{
        document.activeElement.blur();
        delete visualViewport.height;delete visualViewport.offsetTop;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await page.locator("html.ios-kb-open").waitFor({state:"detached"});
    }
    await option(page,"sample-0").tap();
    await option(page,"sample-4").focus();
    await page.keyboard.press("Space");
    assert.equal(await option(page,"sample-4").getAttribute("aria-pressed"),"true");
    if(lang==="zh-CN")await shot(page,"group-roster");
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height});
      await check(page);
      await option(page,"sample-9").scrollIntoViewIfNeeded();
      assert.ok(await option(page,"sample-9").evaluate(el=>{
        const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+15,r.y+r.height/2));
      }));
    }
    await page.setViewportSize({width:390,height:844});
    await option(page,"sample-9").tap();
    await page.evaluate(()=>window.__testSnapshot("avatar"));
    await check(page);
    assert.equal(await name.inputValue(),"海岸观察 · 第七组");
    await submit.tap();
    await page.locator(".tidal-member-sheet").waitFor({state:"detached"});
    const calls=await page.evaluate(()=>window.__sharkyCalls.filter(m=>m.cmd==="create_group_chat"));
    assert.deepEqual(calls.map(m=>m.args),[{name:"海岸观察 · 第七组",members:[0,4,9].map(i=>({providerId:i===9?"dot":"muse",uuid:"sample-"+i}))}]);
  }
  await page.reload();
  await page.evaluate(()=>window.__testSnapshot("roster"));
  await create();
  await check(page);
  await option(page,"study#viewer").tap();
  await option(page,"desk-30").tap();
  const api=page.locator('.group-member-list [data-member-provider="api"]');
  assert.equal(await api.count(),30);
  // Simulate a long selection without varying scrolling latency 28 times.
  await api.evaluateAll(rows=>rows.slice(0,28).forEach(e=>e.click()));
  await option(page,"desk-28").tap();
  await page.locator("#modal-error-box").waitFor();
  await check(page);
  assert.equal(await option(page,"desk-28").getAttribute("aria-pressed"),"false");
  await option(page,"desk-27").tap();
  assert.equal(await page.locator("#modal-error-box").count(),0);
  await submit.tap();
  await page.locator(".tidal-member-sheet").waitFor({state:"detached"});
  const mixed=await page.evaluate(()=>window.__sharkyCalls.find(m=>m.cmd==="create_group_chat").args.members);
  assert.deepEqual(mixed.slice(0,2),[{providerId:"cue",uuid:"study#viewer"},{providerId:"cli",uuid:"desk-30"}]);
  assert.equal(mixed.filter(m=>m.providerId==="api").length,27);
  await page.reload();
  await page.evaluate(()=>window.__testSnapshot("emptyRoster"));
  await create();
  await page.locator(".group-picker-empty").waitFor();
  assert.ok(await submit.isDisabled());
  await page.locator("#modal-cancel-btn").tap();
  await page.close();
  const edit=await open(platform,true,390,844,true);
  await edit.locator("#mobile-group-tools-toggle-btn").tap();
  await edit.locator("#group-edit-members-btn").tap();
  await show(edit);
  await check(edit);
  assert.equal(await edit.locator(".group-previous-members .selected img.avatar-photo").count(),1);
  assert.equal(await edit.locator('[data-toggle-group-member][aria-pressed="true"]').count(),4);
  await shot(edit,"group-edit");
  await option(edit,"sample-7").tap();
  await edit.locator("#modal-group-name-input").fill("清单核对");
  await check(edit);
  await edit.locator("#modal-confirm-btn").tap();
  await edit.locator(".tidal-member-sheet").waitFor({state:"detached"});
  const saved=await edit.evaluate(()=>window.__sharkyCalls.filter(m=>m.cmd==="update_group_chat").map(m=>m.args));
  assert.deepEqual(saved,[{name:"清单核对",groupId:"coast",members:[0,8,9].map(i=>({providerId:i?"dot":"muse",uuid:"sample-"+i}))}]);
  await edit.close();
  console.log(JSON.stringify({suite:"group picker",platform,widths:sizes.map(a=>a[0]),languages:2,touch,limit:30}));
}

// At 320 CSS pixels a template name and the English hop label used to
// cover the last mode. Check hit testing, not just the width of the bar.
async function verifyNarrowRelay(open, shot, platform) {
  const p = await open(platform, true, 320, 668, true);
  const touch = platform === "ios" ? 44 : 48;
  await p.evaluate(() => {
    localStorage.setItem("maam_language", "en");
    localStorage.setItem("sharky_theme_mode", "light");
  });
  await p.reload();
  await p.locator(".group-messages").waitFor();
  await p.evaluate(() => document.fonts.ready);
  const tools = p.locator("#mobile-group-tools-toggle-btn");
  await tools.tap();
  assert.equal(await tools.getAttribute("aria-expanded"), "true");
  const targets = await p.locator("#mobile-group-tools :is(.group-member-chip,.wx-mob-group-ops button)").evaluateAll(
    buttons => buttons.map(b => b.getBoundingClientRect().height));
  assert.ok(targets.length >= 5 && Math.min(...targets) >= touch - 0.5);
  await p.locator("#group-new-topic-btn").tap();
  await p.locator("#group-new-topic-cancel-btn").tap();
  await tools.tap();
  assert.equal(await tools.getAttribute("aria-expanded"), "false");

  const summary = p.locator(".sharky-flow-options summary");
  const expand = async () => {
    if (!await p.locator(".sharky-flow-options[open]").count()) await summary.tap();
  };
  await p.evaluate(() => window.__testSnapshot("template"));
  await expand();
  await p.locator("#group-relay-template-select").selectOption("verify");
  await p.locator('[data-workflow-mode="a2a_relay"][aria-pressed="true"]').waitFor();
  await expand();
  assert.equal(await p.locator("[data-relay-hops]").count(), 6);
  await p.locator('[data-relay-hops="0"]').tap();
  await p.locator('[data-relay-hops="0"][aria-pressed="true"]').waitFor({state:"attached"});
  assert.match(await summary.getAttribute("aria-label"), /No limit/);
  assert.equal(await summary.locator(".tidal-template-mark").innerText(), "Template");
  const buttons = await p.locator(".workflow-mode-btn[data-workflow-mode],.sharky-flow-options summary").evaluateAll(
    controls => controls.map(b => {
      const r = b.getBoundingClientRect();
      return {left:r.left, right:r.right, height:r.height, hit:b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))};
    }));
  assert.equal(buttons.length, 6);
  buttons.forEach(({left,right,height,hit}, i) => {
    assert.ok(hit && height >= touch - 0.5 && right-left >= touch-0.5 &&
      left >= (buttons[i-1]?.right ?? 0) - 0.5 && right <= 320, JSON.stringify(buttons));
  });
  await shot(p, "group-relay-narrow-en");
  await p.close();
  console.log(JSON.stringify({suite:"compact relay",platform,width:320,touch,modes:5,unlimited:true}));
}
