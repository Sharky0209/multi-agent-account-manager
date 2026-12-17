import assert from "node:assert/strict";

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
  }
  await chat.close();
}
