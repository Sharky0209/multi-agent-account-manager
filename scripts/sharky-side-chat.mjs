// Offline reproduction of the 402pt side conversation. No real account data.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM});
try {
  const p=await browser.newPage({viewport:{width:402,height:760}});
  await p.route('**/*',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:`<style>
  body{margin:0;height:100vh}button{position:absolute;left:14px;top:12px;width:32px;height:32px}
  section{position:fixed;inset:0 auto 0 0;width:302px;background:white}a{display:block;padding:20px}
  </style><button aria-label="聊天记录"></button><script>
  window.opens=0;
  document.querySelector('button').onclick=()=>{
    opens++;
    const sheet=document.createElement('section');
    sheet.setAttribute('role','dialog');document.body.append(sheet);
    setTimeout(()=>sheet.innerHTML='<a href="/chat/main">Main</a><a href="/chat/side">Side</a>',300)
  };</script>`}));
  await p.goto('https://muse.ai/chat/rio');
  await p.addScriptTag({path:process.env.SHARKY_SIDEBAR||'src-tauri/src/session_manager/muse_sidebar.js'});
  const send=(a,pt)=>p.evaluate(([a,pt])=>window.__sharkySidebar(a,0,window.__sharkySidebarDocumentNonce,pt),[a,pt]);
  for (const x of [.06,.5,.85]) {
    assert.equal(await send('start',[x,.5]),0);
    assert.equal(await send('finish'),0);
    assert.equal(await send('icon',[17/402,28/760]),2);
    assert.equal(await send('open'),2);
    assert.equal(await p.evaluate(()=>window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce)),1);
    if(x===.06) await p.waitForTimeout(4600);
    assert.equal(await send('open'),1);
    await p.locator('a').last().click({trial:true});
    await p.locator('section').evaluate(el=>el.remove());
  }
  assert.equal(await p.evaluate(()=>opens),3);
  await p.locator('button').evaluate(el=>el.setAttribute('aria-label','Back'));
  assert.equal(await send('icon',[30/402,28/760]),0);
  await p.locator('button').click();
  assert.equal(await send('request'),2);
  assert.equal(await p.evaluate(()=>window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce)),1);
  assert.equal(await p.evaluate(()=>opens),4);
  await p.locator('a').first().click();
  assert.equal(new URL(p.url()).pathname,'/chat/main');
  // Sanitized Rio header and portal. Back and the switcher coexist on threads.
  await p.route('https://muse.ai/thread/fixture', r => r.fulfill({contentType:'text/html',body:`
    <style>body{margin:0}header{display:flex;gap:8px;padding:12px}button{width:32px;height:32px}
    section{position:fixed;inset:0 auto 0 0;width:302px;background:white}
    [role=button]{width:278px;height:36px;margin:12px}</style>
    <header data-testid="hatch-chat-leading-controls">
      <button aria-label="Back to main chat" onclick="backs++"><svg width="24" height="24"></svg></button>
      <button data-testid="hatch-chat-switcher-trigger" style="width:36px;height:36px"><svg width="24" height="24"></svg></button>
    </header>
    <script>
      window.backs=window.opens=0;
      document.querySelector('button:last-child').onclick=()=>{
        opens++;
        document.body.insertAdjacentHTML('beforeend','<section role="dialog"><div data-testid="hatch-chat-search-toolbar"></div><div role="button" data-testid="hatch-thread-row" tabindex="0">Fixture</div></section>');
      };
    </script>`}));
  await p.goto('https://muse.ai/thread/fixture');
  await p.addScriptTag({path:process.env.SHARKY_SIDEBAR||'src-tauri/src/session_manager/muse_sidebar.js'});
  assert.equal(await send('start',[.5,.5]),0);
  assert.equal(await send('finish'),2);
  assert.equal(await send('visible'),1);
  assert.equal(await send('request'),1);
  assert.deepEqual(await p.evaluate(()=>[opens,backs]),[1,0]);
  console.log('PASS: three origins, delayed rows, no second toggle, manual overlap, back guard, row navigation');
} finally { await browser.close(); }
