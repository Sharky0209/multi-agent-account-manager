// Authorized offline WebView-bridge regression; no real provider or account.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const patched = !process.argv.includes('--baseline');
const testPath = process.env.SHARKY_SIDEBAR || 'src-tauri/src/session_manager/muse_sidebar.js';
const browser = await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM});
const bars = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14"><path d="M1 3H13 M1 7H13 M1 11H13" stroke="currentColor"/></svg>';
const menu = '<button id="owner" aria-label="聊天记录" aria-haspopup="dialog">'+bars+'</button>';
const guard = '<button id="second" aria-label="Back">'+bars+'</button>';
const pageMarkup = controls => '<style>body{height:100vh;margin:0}button{position:absolute;left:14px;top:12px;width:32px;height:32px;z-index:1}#second{left:53px}#mask{position:absolute;left:18px;top:19px;width:9px;height:7px;z-index:3}section{position:fixed;z-index:4;inset:0 auto 0 0;width:302px;background:white}section a{display:block;padding:20px}textarea{position:absolute;left:130px;top:600px;width:120px;height:74px}</style>' + controls + '<textarea></textarea><script>window.opens=0;window.back=0;owner.onclick=()=>{if(document.querySelector("section")){document.querySelector("section").remove();return}opens++;const sheet=document.createElement("section");sheet.setAttribute("role","dialog");document.body.append(sheet);setTimeout(()=>sheet.innerHTML="<a href=\'/chat/main\'>Main</a><a href=\'/chat/side\'>Side</a>",350)};if(window.second)second.onclick=()=>back++;</script>';
const viewport={width:402,height:760};
const hint=(x=30,y=28)=>[x/viewport.width,y/viewport.height];

async function setup(html, route='/chat/fake-private-url') {
  const p=await browser.newPage({viewport});
  await p.route('**/*',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:pageMarkup(html)}));
  await p.goto('https://muse.ai'+route);
  await p.addScriptTag({path:testPath});
  return p;
}
const command=(p,a,pt,nonce,request,route)=>p.evaluate(([action,point,token,id,url])=>
  window.__sharkySidebar(action,0,token??window.__sharkySidebarDocumentNonce,point,id??undefined,id==null?undefined:url??location.href),
  [a,pt,nonce,request,route]);
const report=p=>p.evaluate(()=>JSON.parse(window.__sharkySidebarReport()));
const counts=p=>p.evaluate(()=>[window.opens,window.back]);
const awaitRows=p=>p.evaluate(()=>window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce));
const checks=[];
async function test(name, html, fn, route) {
  const p=await setup(html,route);
  try { await fn(p); checks.push(name); } finally { await p.close(); }
}
async function completedRequest(reproduce) {
  await test('completed-scope-cannot-reopen-after-trusted-close',menu.replace('聊天记录','Open sidebar'),async p=>{
    await p.evaluate(()=>document.addEventListener('keydown',event=>{
      if (event.isTrusted && event.key==='Escape') document.querySelector('section')?.remove();
    }));
    assert.equal(await command(p,'request',undefined,undefined,'881'),2);
    assert.equal(await p.evaluate(()=>window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce,'881',location.href)),1);
    assert.equal(await command(p,'visible',undefined,undefined,'881'),1);
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('section').count(),0);
    assert.deepEqual(await counts(p),[1,0]);
    assert.equal(await command(p,'open',undefined,undefined,'881'),reproduce?2:0);
    assert.deepEqual(await counts(p),[reproduce?2:1,0]);
    if (!reproduce) {
      assert.equal(await command(p,'icon',hint(),undefined,'881'),0);
      assert.equal(await command(p,'request',undefined,undefined,'881'),-4);
      assert.equal(await command(p,'visible',undefined,undefined,'881'),0);
      assert.deepEqual(await counts(p),[1,0]);
      assert.equal(await command(p,'request',undefined,undefined,'882'),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[2,0]);
    }
  });
}
try {
  if (process.argv.includes('--settled-repro')) {
    await completedRequest(true);
    console.log('SETTLED_REPRO: old completed id reopened once after trusted Escape; same id clicked twice overall');
  } else {
  await test('official-history-plus-proven-Back',menu+guard,async p=>{
    assert.equal(await command(p,'start',[.06,.5]),0);
    assert.equal(await command(p,'finish'),0);
    const pre=await report(p);
    assert.equal(pre.armed,false);
    assert.equal(pre.phase,'awaiting-unique-control');
    assert.equal(pre.samples.at(-1).openingCandidates,0);
    assert.equal(await command(p,'icon',hint()),patched?2:0);
    if (!patched) {
      assert.deepEqual(await counts(p),[0,0]);
      await p.locator('#owner').click();
      await p.locator('a').first().waitFor({state:'visible'});
      assert.equal(await command(p,'visible'),1);
    } else {
      assert.deepEqual(await report(p).then(r=>r.iconProbe),
        {reason:'icon-button-verified',rawButtons:2,remainingButtons:1,pointOwned:true});
      // Hydration may already have completed on a busy CI host. Neither status may click again.
      assert.ok([1,2].includes(await command(p,'icon',hint())));
      assert.ok([1,2].includes(await command(p,'open')));
      assert.equal(await awaitRows(p),1);
      assert.equal(await command(p,'visible'),1);
    }
    assert.deepEqual(await counts(p),[1,0]);
  });
  if (!patched) {
    console.log('BASELINE_REPRO: committed gesture + exact icon + known Back -> no control and zero clicks; manual -> visible');
  } else {
    const rejected=async(p,point,reason)=>{
      assert.equal(await command(p,'request'),0);
      assert.equal(await command(p,'icon',point),0);
      assert.equal((await report(p)).iconProbe.reason,reason);
      assert.deepEqual(await counts(p),[0,0]);
    };
    const mobile = (top,name) => '<button id="owner" style="padding:4px;border:0;left:12px;top:'+top+'px" aria-label="'+name+'" aria-haspopup="true">'+bars.replaceAll('14','24')+'</button>';
    for (const top of [14,20]) {
      await test('localized-sidebar-'+top,mobile(top,'浏览全部聊天'),async p=>{
        assert.equal(await command(p,'start',[.68,.5],undefined,'71'),0);
        assert.equal(await command(p,'finish',undefined,undefined,'71'),0);
        assert.equal(await command(p,'icon',hint(28,36),undefined,'71'),2);
        assert.equal((await report(p)).iconProbe.reason,'icon-svg-verified');
        assert.equal(await awaitRows(p),1);
        await p.locator('a').last().click({trial:true});
        assert.deepEqual(await counts(p),[1,0]);
      });
    }
    for(const mode of ['crop','low-contrast','displaced','replaced']) {
      await test('side-chat-'+mode,mobile(14,'浏览全部聊天'),async p=>{
        assert.equal(await command(p,'request',undefined,undefined,'90'),0);
        const box=await p.evaluate(()=>window.__sharkySidebarIconBox(window.__sharkySidebarDocumentNonce,'90',location.href));
        assert.deepEqual(box,[12/402,14/760,32/402,32/760]);
        if (mode==='replaced') {
          await p.evaluate(()=>owner.replaceWith(owner.cloneNode(true)));
          assert.equal(await command(p,'icon',hint(28,30),undefined,'90'),0);
          assert.equal((await report(p)).iconProbe.reason,'icon-owner-changed');
          return;
        }
        await p.evaluate(()=>owner.style.top='20px');
        const action=mode==='low-contrast'?'open':'icon';
        assert.equal(await command(p,action,hint(28,mode==='displaced'?97:30),undefined,'90'),2);
        assert.equal(await awaitRows(p),1);
        assert.deepEqual(await counts(p),[1,0]);
      });
    }
    await test('nested-main-row',menu,async p=>{
      await p.evaluate(()=>{
        const panel=document.createElement('section');
        panel.setAttribute('role','dialog');
        panel.innerHTML='<div role="button" style="height:36px">主聊天<span>现在</span><i></i></div><div>旁聊<span>+</span><i></i></div>';
        document.body.append(panel);
      });
      assert.equal(await command(p,'visible'),1);
    });
    await test('compact-profile-rejected',mobile(14,'Account menu'),p=>rejected(p,hint(),'icon-other-action'));
    await test('compact-offset-rejected',mobile(14,'浏览全部聊天'),p=>rejected(p,hint(13,30),'icon-name-unverified'));
    await test('never-click-Back-itself',menu+guard,p=>rejected(p,hint(69,28),'icon-hit-mismatch'));
    await test('unknown-competitor-keeps-ambiguity',menu+guard.replace('Back','Unclassified action'),p=>rejected(p,hint(),'icon-ambiguous-button'));
    await test('two-history-controls-keeps-ambiguity',menu+guard.replace('Back','历史会话'),p=>rejected(p,hint(),'icon-ambiguous-button'));
    await test('never-widen-unlabeled-primary',menu.replace(' aria-label="聊天记录"','').replace('M1 3H13 M1 7H13 M1 11H13','M7 1V13')+guard,p=>rejected(p,hint(),'icon-ambiguous-button'));
    await test('topmost-real-hit-must-belong-to-owner',menu+'<div id="mask"></div>',p=>rejected(p,hint(22,22),'icon-hit-mismatch'));
    await test('legacy-single-official-owner-still-opens',menu,async p=>{
      assert.equal(await command(p,'request'),0);
      assert.equal(await command(p,'icon',hint()),2);
      assert.equal(await command(p,'open'),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('cancelled-gesture-and-old-document-nonce',menu+guard,async p=>{
      assert.equal(await command(p,'start',[.07,.6]),0);
      assert.equal(await command(p,'cancel'),0);
      assert.equal(await command(p,'icon',hint()),0);
      assert.equal((await report(p)).iconProbe.reason,'icon-no-current-commit');
      assert.equal(await command(p,'icon',hint(),'expired-nonce'),-4);
      assert.deepEqual(await counts(p),[0,0]);
    });
    await test('cancel-after-commit-prevents-delayed-icon',menu+guard,async p=>{
      assert.equal(await command(p,'request'),0);
      assert.equal(await command(p,'cancel'),0);
      assert.equal(await command(p,'icon',hint()),0);
      assert.deepEqual(await counts(p),[0,0]);
    });
    await test('same-document-navigation-expires-image-hint',menu+guard,async p=>{
      assert.equal(await command(p,'request'),0);
      await p.evaluate(()=>history.pushState({},'','/chat/another-private-path'));
      assert.equal(await command(p,'icon',hint()),0);
      const e=await report(p);
      assert.equal(e.iconProbe.reason,'icon-no-current-commit');
      assert.ok(!JSON.stringify(e).includes('another-private-path'));
      assert.deepEqual(await counts(p),[0,0]);
    });
    await test('same-url-two-requests-reject-old-image-and-cancel',menu+guard,async p=>{
      assert.equal(await command(p,'request',undefined,undefined,'51'),0);
      assert.equal(await command(p,'request',undefined,undefined,'52'),0);
      assert.equal(await command(p,'icon',hint(),undefined,'51'),0);
      assert.equal(await command(p,'cancel',undefined,undefined,'51'),0);
      assert.deepEqual(await counts(p),[0,0]);
      assert.equal(await command(p,'icon',hint(),undefined,'52'),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('late-entry-open-and-cancel-cannot-cross-new-request',menu+guard,async p=>{
      assert.equal(await command(p,'request',undefined,undefined,'501'),0);
      assert.equal(await command(p,'request',undefined,undefined,'502'),0);
      for (const a of ['request','start','open','move','finish','visible']) {
        assert.equal(await command(p,a,[.05,.7],undefined,'501'),-4);
      }
      assert.equal(await command(p,'cancel',undefined,undefined,'501'),0);
      assert.equal(await command(p,'icon',hint(),undefined,'501'),0);
      const oldRows=await p.evaluate(()=>window.__sharkySidebarAwaitRows(window.__sharkySidebarDocumentNonce,'501',location.href));
      assert.equal(oldRows,-4);
      assert.deepEqual(await counts(p),[0,0]);
      assert.equal(await command(p,'icon',hint(),undefined,'502'),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('decimal-UInt64-sequence-does-not-use-unsafe-Number',menu+guard,async p=>{
      assert.equal(await command(p,'request',undefined,undefined,'18446744073709551616'),-4);
      assert.equal(await command(p,'request',undefined,undefined,'9007199254740992'),0);
      assert.equal(await command(p,'request',undefined,undefined,'9007199254740993'),0);
      assert.equal(await command(p,'icon',hint(),undefined,'9007199254740992'),0);
      assert.equal(await command(p,'icon',hint(),undefined,'9007199254740993'),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('cancel-tombstone-before-delayed-first-entry',menu+guard,async p=>{
      assert.equal(await command(p,'cancel',undefined,undefined,'81'),0);
      assert.equal(await command(p,'start',[.07,.66],undefined,'81'),-4);
      assert.equal(await command(p,'request',undefined,undefined,'81'),-4);
      assert.equal(await command(p,'open',undefined,undefined,'81'),-4);
      assert.deepEqual(await counts(p),[0,0]);
    });
    await test('captured-route-and-commit-window-required',menu+guard,async p=>{
      const original=p.url();
      await p.evaluate(()=>history.pushState({},'','/chat/not-the-captured-page'));
      assert.equal(await command(p,'request',undefined,undefined,'90',original),-4);
      assert.equal(await command(p,'request',undefined,undefined,'91'),0);
      await p.evaluate(()=>{
        const base=performance.now.bind(performance);
        Object.defineProperty(performance,'now',{value:()=>base()+7100});
      });
      assert.equal(await command(p,'open',undefined,undefined,'91'),-4);
      assert.equal(await command(p,'icon',hint(),undefined,'91'),0);
      assert.deepEqual(await counts(p),[0,0]);
    });
    await test('preserve-Android-legacy-three-argument-bridge',menu.replace('聊天记录','Open sidebar'),async p=>{
      assert.equal(await p.evaluate(()=>window.__sharkySidebar('request',0,window.__sharkySidebarDocumentNonce)),2);
      assert.equal(await p.evaluate(()=>window.__sharkySidebar('open',0,window.__sharkySidebarDocumentNonce)),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('ordinary-semantic-menu-does-not-repeat-trusted-manual-press',menu.replace('聊天记录','Open sidebar'),async p=>{
      await p.evaluate(()=>{
        const button=document.querySelector('#owner'), old=button.onclick;
        window.manualCalls=0;
        button.onclick=event=>{
          if (event.isTrusted) { manualCalls++; window.finishTrustedPress=()=>old.call(button,event); }
          else old.call(button,event);
        };
      });
      await p.locator('#owner').click();
      assert.equal(await p.locator('section').count(),0);
      assert.equal(await command(p,'request',undefined,undefined,'718'),2);
      assert.deepEqual(await counts(p),[0,0]);
      await p.evaluate(()=>window.finishTrustedPress());
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
      assert.equal(await p.evaluate(()=>manualCalls),1);
    });
    await test('manual-wins-during-sheet-hydration',menu+guard,async p=>{
      await p.locator('#owner').click();
      assert.equal(await command(p,'request'),2);
      assert.equal(await awaitRows(p),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('same-owner-trusted-tap-before-portal-not-toggled',menu+guard,async p=>{
      await p.evaluate(() => {
        const button=document.querySelector('#owner'), old=button.onclick;
        window.manualCalls=0;
        button.onclick=event=>{
          if (event.isTrusted) {
            manualCalls++;
            window.finishTrustedPress=()=>old.call(button,event);
          } else old.call(button,event);
        };
      });
      await p.locator('#owner').click();
      assert.equal(await p.locator('section').count(),0);
      assert.equal(await command(p,'request',undefined,undefined,'71'),0);
      assert.equal(await command(p,'icon',hint(),undefined,'71'),2);
      assert.deepEqual(await counts(p),[0,0]);
      await p.evaluate(()=>window.finishTrustedPress());
      assert.equal(await awaitRows(p),1);
      assert.equal(await p.evaluate(()=>manualCalls),1);
      assert.deepEqual(await counts(p),[1,0]);
    });
    await test('authentication-block-drops-previous-image-scope',menu+guard,async p=>{
      assert.equal(await command(p,'request',undefined,undefined,'61'),0);
      await p.evaluate(()=>{
        const box=document.createElement('input');
        box.type='password'; box.id='fake-auth-field'; document.body.append(box);
      });
      assert.equal(await command(p,'icon',hint(),undefined,'61'),-2);
      await p.locator('#fake-auth-field').evaluate(el=>el.remove());
      assert.equal(await command(p,'icon',hint(),undefined,'61'),0);
      assert.deepEqual(await counts(p),[0,0]);
    });
    await test('preserve-form-edit-and-authentication',menu+guard,async p=>{
      assert.equal(await command(p,'start',[.5,.85]),-2);
      assert.equal(await command(p,'request'),-2);
      assert.deepEqual(await counts(p),[0,0]);
    },'/login');
    await test('rejected-gesture-over-editor',menu+guard,async p=>{
      assert.equal(await command(p,'start',[.5,.85]),-3);
      assert.equal(await command(p,'icon',hint()),0);
      assert.deepEqual(await counts(p),[0,0]);
    });
    await completedRequest(false);
    console.log('PATCHED_PASS '+JSON.stringify(checks));
  }
  }
} finally { await browser.close(); }
