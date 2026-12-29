// Run with SHARKY_CHROMIUM=/path/to/chromium. All documents are intercepted
// fixtures. The CDP isolated world exercises the same boundary as WKContentWorld
// without claiming to be an iPhone. See ios-swipe-tests/ for actual UIKit input.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const read = file => readFileSync(file,"utf8").replace(/\r\n/g,"\n");
const native = "src-tauri/plugins/account-session/ios/Sources/";
const drawer = read(native+"SharkyDrawer.swift");
const veto = read(native+"SharkyRightSwipe.swift").match(/static let hitTest = #"""\n([\s\S]*?)\n"""#/)[1];
const android = read("src-tauri/plugins/account-session/android/src/main/java/com/ldjx/accountmanager/SharkyDrawer.kt");
assert.equal(android.match(/private val hitTest = """\n([\s\S]*?)\n"""/)[1],veto,"Both platforms must exclude the same controls.");
const bridge = read("src-tauri/src/session_manager/muse_sidebar.js");
const timezone = read("src-tauri/src/platform.rs").split("pub fn build_timezone_override_init_js")[1]
  .split('r#"')[1].split('"#')[0].replaceAll("{{","{").replaceAll("}}","}");
const html = read("scripts/ios-swipe-tests/fixture.html");
const browser = await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const world = drawer.match(/sidebarWorld = WKContentWorld\.world\(name: "(.*?)"\)/)[1];
const state = [];
try {
  for (const [tz, offset] of [["Asia/Shanghai",-480],["America/Denver",420]]) {
    const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors = [];
    page.on("pageerror",error => errors.push(error.message));
    await page.route("**/*",r=>r.request().isNavigationRequest()
      ? r.fulfill({body:html,contentType:"text/html; charset=utf-8"}) : r.abort());
    await page.addInitScript({content:timezone.replace("{tz_json}",JSON.stringify(tz))});
    await page.addInitScript(() => {
      window.webkit={messageHandlers:{result:{postMessage:msg=>{window.statusText=msg;}}}};
      // A conflicting page-world global must not suppress the isolated script.
      window.__sharkySidebar = () => { throw Error("wrong world"); };
    });
    const cdp=await page.context().newCDPSession(page);
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument",{source:bridge,worldName:world});
    await page.goto("https://muse.ai/chat/local");
    const frameId=(await cdp.send("Page.getFrameTree")).frameTree.frame.id;
    const {executionContextId:contextId}=await cdp.send("Page.createIsolatedWorld",{frameId,worldName:world});
    async function run(expression) {
      const {result, exceptionDetails}=await cdp.send("Runtime.evaluate",{contextId,expression,returnByValue:true});
      assert.equal(exceptionDetails,undefined,exceptionDetails?.exception?.description);
      return result.value;
    }
    const command = (a,p=0) => run("window.__sharkySidebar('"+a+"',"+p+",window.__sharkySidebarDocumentNonce,[0.023,0.7])");
    const hit = (x,y) => run("((x,y)=>{"+veto+"})("+x+","+y+")");
    const date=await page.evaluate(()=>[new Intl.DateTimeFormat().resolvedOptions().timeZone,
      new Date("2026-01-15T12:00:00Z").getTimezoneOffset(),typeof Intl.DateTimeFormat().format]);
    assert.deepEqual(date,[tz,offset,"function"]);
    assert.match(await run("window.__sharkySidebarDocumentNonce"),/^[a-f0-9]{32}$/);
    await page.evaluate(()=>document.querySelector("input").focus());
    for (const x of [.21,.49,.72,.995]) {
      for (const y of [.16,.27,.38,.49]) assert.equal(await hit(x,y),false,"control @ "+x+","+y);
      assert.equal(await hit(x,.7),true,"body while a different editor is focused");
    }
    await page.evaluate(()=>document.querySelector("input").blur());
    assert.equal(await command("start"),0);
    await command("move",.55);
    await command("cancel");
    assert.equal(await page.evaluate(()=>count),0);
    assert.equal(await command("start"),0);
    assert.equal(await command("finish",1),2);
    assert.equal(await command("open"),2);
    assert.equal(await command("visible"),0,"a loading panel is not a chat");
    await page.locator("[data-session-id]").waitFor();
    assert.equal(await command("visible"),1);
    assert.equal(await command("open"),1);
    assert.equal(await page.evaluate(()=>count),1);
    await page.locator("[data-session-id]").click();
    assert.equal(await page.evaluate(()=>window.statusText),"selected");
    for (const content of [
      '<button disabled data-session-id="s">disabled</button>',
      '<div data-session-id="s">non-interactive</div>',
      '<button aria-disabled="true" data-session-id="s">disabled</button>',
      '<button style="pointer-events:none" data-session-id="s">disabled</button>',
      '<a href="https://external.invalid/chat/x">external</a>',
      '<button>New chat</button><button>Settings</button>',
      '<div>主聊天</div><div>旁聊</div><button>+</button>',
    ]) {
      await page.locator("aside").evaluate((el,markup)=>el.innerHTML=markup,content);
      assert.equal(await command("visible"),0,content);
    }
    await page.evaluate(()=>{
      document.querySelector("aside").remove();
      const portal=document.createElement("div");
      portal.style="position:fixed;inset:0 22% 0 0;background:white;";
      portal.innerHTML='<input type="search" placeholder="搜索"><div role="button" style="margin-top:100px;height:50px"><span>主聊天</span><time>刚刚</time></div><h3>旁聊</h3>';
      document.body.appendChild(portal);
    });
    assert.equal(await command("visible"),1,"unlabelled Chinese portal");
    const swipeDismiss=async(dx,dy,abort=false,x=225,y=498)=>{
      const touch=(type,t)=>cdp.send("Input.dispatchTouchEvent",{type,
        touchPoints:t===undefined?[]:[{x:x+dx*t,y:y+dy*t}]});
      await touch("touchStart",0);
      assert.equal(await hit(.5,.6),false,"open sidebar must reserve its left swipe");
      for(const t of [.25,.5,.75,1])await touch("touchMove",t);
      await touch(abort?"touchCancel":"touchEnd");
      await page.waitForFunction(()=>!document.documentElement.hasAttribute("data-sharky-sidebar-drag"));
    };
    await page.evaluate(()=>{
      window.wrong=window.closes=0;
      const trap=document.createElement("button");
      trap.id="unsafe";
      trap.style="position:fixed;inset:0 0 0 auto;width:20%;height:100%";
      trap.onclick=()=>wrong++;
      document.body.appendChild(trap);
    });
    await swipeDismiss(-90,8);
    assert.equal(await page.evaluate(()=>wrong),0,"right-side button is never a backdrop");
    await page.evaluate(()=>{
      const veil=document.createElement("div");
      veil.dataset.slot="sheet-overlay";
      veil.style="position:fixed;inset:0 0 0 auto;width:20%";
      veil.onclick=()=>{closes++;veil.previousElementSibling.remove();veil.remove()};
      document.getElementById("unsafe").replaceWith(veil);
    });
    await swipeDismiss(-12,110);await swipeDismiss(-90,12,true);await swipeDismiss(-24,5);
    assert.equal(await page.evaluate(()=>closes),0);
    await swipeDismiss(-90,78);
    assert.equal(await page.evaluate(()=>closes),1);
    assert.equal(await command("visible"),0);
    assert.equal(await hit(.5,.6),true,"native account switcher restored");
    // A real mobile portal can wrap both the sheet and the exposed shade.
    // Its history rows may be links, with an independent vertical scroller.
    await page.evaluate(()=>{
      window.mountSheet=()=>{
        const shade=document.createElement("div");
        shade.setAttribute("data-testid","hatch-chat-switcher-overlay");
        shade.style="position:fixed;inset:0;background:#0009";
        shade.innerHTML='<section role="dialog" style="width:305px;height:100%;background:white">'+
          '<header data-testid="hatch-chat-search-toolbar" style="height:82px">聊天列表</header>'+
          '<div style="height:430px;overflow-y:auto">'+
          Array.from({length:20},(_,i)=>'<div role="button" data-testid="hatch-thread-row" style="height:56px">话题'+i+'</div>').join("")+
          '</div></section>';
        shade.querySelectorAll('[role=button]').forEach(el=>el.onclick=()=>wrong++);
        shade.onclick=e=>{if(e.target===shade){closes++;shade.remove()}};
        document.body.replaceChildren(shade);
      };
    });
    for(const [x,y,dx] of [[123,42,-73],[90,112,-62],[63,652,-38],[242,228,-98],[363,394,-86]]){
      await page.evaluate(()=>mountSheet());
      const before=await page.evaluate(()=>closes);
      await swipeDismiss(dx,32,false,x,y);
      assert.deepEqual(await page.evaluate(()=>[closes,wrong]),[before+1,0],"full screen at "+x+","+y);
    }
    const report=await run("window.__sharkySidebarReport()");
    assert.ok(!report.includes('"sample"') && !report.includes("https:") && !report.includes("主聊天"));
    await page.evaluate(()=>document.body.replaceChildren());
    for(const markup of [
      '<button><svg width="24" height="24"><circle r="10" cx="12" cy="12"/></svg></button>',
      '<button id="menu"><svg width="24" height="24"><path d="M4 4L20 20M20 4L4 20" stroke="black"/></svg></button>',
      '<button id="menu"><svg width="24" height="24"><path d="M4 4H20M4 4H20" stroke="black"/></svg></button>',
      '<button aria-label="Account menu">menu</button>',
      '<button aria-label="New chat"><svg><path d="M2 4H20M3 8H14"/></svg></button>',
      '<button data-slot="sidebar-trigger"></button><input type="password">',
      '<form><button aria-label="Open sidebar">submit</button></form>',
    ]) {
      await page.evaluate(markup=>{document.body.innerHTML=markup;document.querySelector("button").onclick=()=>count++;},markup);
      assert.ok(await command("request")<=0);
      assert.equal(await page.evaluate(()=>count),1,"wrong control clicked");
    }
    assert.deepEqual(errors,[]);
    state.push({tz,offset,isolated:true,clicks:1,pointChecks:20,disabledOrEmpty:7,unrelated:7});
    await page.close();
  }
  console.log(JSON.stringify(state));
} finally { await browser.close(); }
