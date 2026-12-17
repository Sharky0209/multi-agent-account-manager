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
  await overlay.locator("#desktop-drawer-close-btn").click();
  await overlay.waitFor({ state: "detached" });
  assert.deepEqual(await stage.boundingBox(), before);
}

// Use a real viewport, not an extra overlay that can conceal the last row.
// Only the two insets are simulated. The tested layout and controls ship.
export async function verifyMobileViews(open, shot, platform) {
  for (const [width, height, bottom] of [[390,844,34],[360,760,0],[768,1024,20]]) {
    const page = await open(platform, false, width, height, true);
    await page.addStyleTag({content: `
      :root { --nav-safe-bottom: ${bottom}px; }
      :root[data-platform=ios] #app .wx-mobile {padding-top:${bottom ? 52 : 0}px;}`});
    for (const tab of ["messages", "contacts", "me"]) {
      if (tab !== "messages") await page.locator(`[data-mobile-tab="${tab}"]`).click();
      const view = page.locator(".mobile-im-scroll");
      await view.first().waitFor();
      await page.evaluate(() => Promise.all(document.getAnimations().filter(
        a => a.effect?.getTiming().iterations === 1).map(a => a.finished.catch(()=>{}))));
      if (width === 390) await shot(page, "review-" + tab);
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
  for (const width of [320,360,390,768]) {
    await chat.setViewportSize({width,height:844});
    const bad = await chat.locator(".group-auth-card,.group-error-box,.group-error-ops,.group-bubble,.group-input-row").evaluateAll(
      nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth]));
    assert.deepEqual(bad,[], "overflow at "+width+" "+JSON.stringify(bad));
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
