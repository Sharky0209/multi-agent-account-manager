// 402 × 86, unnamed opener and plain portal are fixtures reproducing the
// diagnostic shape. No cookies, providers, external requests or live accounts.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const source = readFileSync(process.env.SHARKY_SIDEBAR || 'src-tauri/src/session_manager/muse_sidebar.js','utf8');
const html = readFileSync('scripts/ios-swipe-tests/portal.html','utf8');
const browser = await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const results=[];
try {
  const page=await browser.newPage({viewport:{width:402,height:765},isMobile:true,hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.request().isNavigationRequest()
    ? r.fulfill({body:html,contentType:'text/html;charset=utf-8'}) : r.abort());
  await page.addInitScript(()=>{window.webkit={messageHandlers:{result:{postMessage:m=>{window.result=m;}}}}});
  const client=await page.context().newCDPSession(page);
  const worldName='Sharky.MuseSidebar';
  await client.send('Page.enable');
  await client.send('Page.addScriptToEvaluateOnNewDocument',{source,worldName});
  let contextId;
  async function reset() {
    await page.goto('https://muse.ai/');
    const frameId=(await client.send('Page.getFrameTree')).frameTree.frame.id;
    contextId=(await client.send('Page.createIsolatedWorld',{frameId,worldName})).executionContextId;
  }
  async function run(expression){
    const {result,exceptionDetails}=await client.send('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true});
    assert.equal(exceptionDetails,undefined,exceptionDetails?.exception?.description);
    return result.value;
  }
  const send=(cmd,point=[.03,.7])=>run(`window.__sharkySidebar('${cmd}',0.9,window.__sharkySidebarDocumentNonce,${JSON.stringify(point)})`);
  const report=async()=>JSON.parse(await run('window.__sharkySidebarReport()'));
  const tapRow=async()=>{
    await page.locator('#panel .main').waitFor({timeout:1300});
    assert.equal(await send('visible'),1,'a visible, actionable main conversation');
    await page.locator('#panel .main').tap();
    assert.equal(await page.evaluate(()=>window.result),'selected');
  };
  await reset();
  assert.equal(await send('start'),0);
  const code=await send('finish');
  const first=await report();
  const initial=first.samples[0];
  console.log('corner fixture',{code,phase:first.phase,candidates:initial.openingCandidates,
    header:initial.taggedPanels[0]?.dims,rows:initial.taggedPanels[0]?.conversationRows});
  if(process.env.SHARKY_BASELINE){
    assert.equal(code,0);
    assert.equal(first.phase,'awaiting-unique-control');
    assert.equal(first.samples.at(-1).openingCandidates,0);
    assert.deepEqual(first.samples.at(-1).taggedPanels[0].dims,[402,86,402,86]);
    assert.ok(await run('window.__sharkySidebarArmDiagnostic()'));
    await page.locator('#toggle').tap();
    await page.locator('#panel .main').waitFor();
    const after=await report();
    if(process.env.DEBUG_TAP)console.log(JSON.stringify(after.samples.map(s=>[s.event,s.openingCandidates,s.manualOrClickedControl?.tag,s.confirmedVisible])),after.armed);
    assert.ok(after.armed && !after.samples.some(s=>s.event==='manual-click'));
    console.log('0.9.8 reproduced: manual tap worked but left no trace, armed remained true');
  }else{
    assert.equal(code,2);
    assert.equal(await send('visible'),0);
    assert.equal(await send('open'),2);
    assert.equal(await run('window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce)'),1);
    await tapRow();
    assert.equal(await page.evaluate(()=>count),1);
    results.push('unnamed rounded two-line glyph, closed trigger, plain portal, one click');
    await reset();
    await page.evaluate(()=>{
      const glyph=toggle.querySelector('svg');
      glyph.removeAttribute('aria-hidden');
      glyph.setAttribute('role','button');
      glyph.setAttribute('aria-label','Open chat list');
      glyph.addEventListener('click',()=>toggle.click());
      toggle.replaceWith(glyph);
    });
    assert.equal(await send('request'),2,'a standalone SVG owner has no HTMLElement.click method');
    await tapRow();
    assert.equal(await page.evaluate(()=>count),1);
    results.push('standalone SVG control activated once');
    await reset();
    assert.equal(await send('request'),2);
    assert.equal(await run("window.__sharkySidebarAwaitRows('wrong-document')"),-4);
    assert.equal(await run(`(() => {
      const nonce=window.__sharkySidebarDocumentNonce;
      const result=window.__sharkySidebarAwaitRows(nonce);
      window.__sharkySidebar('cancel',0,nonce);
      return result;
    })()`),-1);
    assert.equal(await page.evaluate(()=>count),1);
    await reset();
    assert.equal(await send('request'),2);
    await run('window.checkRow=window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce); true');
    await page.evaluate(()=>history.pushState({},'', '/new-route'));
    assert.equal(await run('window.checkRow'),-1);
    assert.equal(await page.evaluate(()=>count),1);
    results.push('document-local mount observation, cancellation, stale nonce and route isolation');
    await reset();
    assert.equal(await send('request'),2);
    await page.locator('#panel .main').waitFor();
    await run('const stamp=performance.now(); Object.defineProperty(performance,"now",{value:()=>stamp+14000}); true');
    assert.equal(await send('visible'),1,'a suspended client must check existing rows before declaring timeout');
    assert.equal(await page.evaluate(()=>count),1);
    results.push('same-page delayed read can confirm the actual row without a second click');
    await reset();
    await page.locator('#toggle').evaluate(el=>{
      el.innerHTML='<i aria-hidden="true" style="width:26px;height:26px;background:#888"></i>';
      el.setAttribute('aria-label','private title');
      el.dataset.custom='private';
    });
    assert.equal(await send('request'),0,'an opaque icon alone is not a menu');
    const rejected=await report();
    assert.ok(rejected.samples.at(-1).hits.some(hit=>hit.touchable && hit.rect.length===4));
    assert.ok(!JSON.stringify(rejected).includes('private'));
    assert.ok(await run('window.__sharkySidebarArmDiagnostic()'));
    await page.locator('#toggle i').tap();
    await page.locator('#panel .main').waitFor();
    await page.waitForTimeout(420);
    const after=await report();
    if(process.env.DEBUG_TAP)console.log(JSON.stringify(after.samples.map(s=>[s.event,s.openingCandidates,s.manualOrClickedControl?.tag,s.confirmedVisible])),after.armed);
    assert.ok(!after.armed && after.samples.some(s=>s.event==='manual-click'));
    assert.ok(after.samples.some(s=>s.event==='manual-verified'));
    assert.ok(!/private|https|测试页|主聊天|旁聊|刚刚/.test(JSON.stringify(after)));
    await tapRow();
    assert.equal(await send('request'),2);
    await tapRow();
    assert.equal(await page.evaluate(()=>count),2);
    await page.evaluate(()=>history.pushState({},'', '/other'));
    assert.equal(await send('request'),0,'no carry-over on route change');
    results.push('trusted tap learned only after row verification, URL scoped, sanitized');
    await reset();
    await page.locator('#toggle').evaluate(el=>{el.innerHTML='<canvas width="24" height="24"></canvas>';});
    assert.equal(await send('request'),0);
    assert.equal(await send('icon',[34/402,43/765]),2);
    assert.equal(await send('icon',[34/402,43/765]),2);
    await tapRow();
    assert.equal(await page.evaluate(()=>count),1);
    results.push('validated image hint, one click');
    await reset();
    await page.evaluate(()=>{
      const previous=document.querySelector('#toggle');
      const another=previous.cloneNode(true);
      another.removeAttribute('id');
      another.style='position:fixed;left:57px;top:25px;width:36px;height:36px';
      another.onclick=()=>count++;
      document.querySelector('nav').append(another);
    });
    assert.equal(await send('request'),0);
    assert.equal((await report()).samples.at(-1).openingCandidates,2);
    assert.equal(await send('icon',[34/402,43/765]),0);
    assert.equal(await page.evaluate(()=>count),0);
    results.push('an image hint cannot override competing controls');
    await reset();
    assert.equal(await send('request'),2);
    await page.locator('#panel .main').waitFor();
    await page.locator('#panel .main').evaluate(el=>el.setAttribute('aria-disabled','true'));
    assert.equal(await send('visible'),0);
    await page.locator('#panel .main').evaluate(el=>{
      el.removeAttribute('aria-disabled');
      const cover=document.createElement('div');
      cover.style='position:fixed;inset:0;z-index:8';
      document.body.append(cover);
    });
    assert.equal(await send('visible'),0);
    assert.equal(await page.evaluate(()=>count),1);
    results.push('disabled and occluded rows never confirm a successful open');
    for(const bad of ['<button aria-label="New chat"></button>','<a href="/other"></a>','<button disabled></button>',
      '<div role="dialog"><button></button></div>','<button aria-label="Account menu"></button>','<input type="password">']){
      await reset();
      await page.evaluate(bad=>{document.querySelector('nav').innerHTML=bad;document.querySelector('nav').lastElementChild.id='toggle';
        document.querySelector('nav').onclick=()=>count++;},bad);
      assert.ok(await send('icon',[34/402,43/765])<=0);
      assert.equal(await page.evaluate(()=>count),0);
    }
    results.push('unrelated icons, disabled controls, links, modal and auth refused');
    await reset();
    assert.ok(await run('window.__sharkySidebarArmDiagnostic()'));
    await page.waitForTimeout(5350);
    const expired=await report();
    assert.ok(!expired.armed && expired.samples.some(s=>s.event==='manual-expired'));
    results.push('five-second arm and bounded expiry');
    assert.deepEqual(errors,[]);
    console.log({results,realRequests:0,realAccounts:0});
  }
}finally{await browser.close();}
