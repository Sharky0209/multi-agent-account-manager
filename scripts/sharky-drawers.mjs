import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function verifySidebar(p, openSession) {
  const js = await readFile("src-tauri/src/session_manager/muse_sidebar.js", "utf8");
  await p.setViewportSize({width:390,height:740});
  await p.evaluate(() => {
    // Simulate a provider document, including an unrelated button to its left.
    document.body.innerHTML = '<button aria-label="新建对话">+</button><button aria-label="Open sidebar">☰</button>' +
      '<aside hidden style="position:fixed;left:0;top:0;width:290px;bottom:0"><button>主聊天</button><h3>旁聊</h3>' +
      '<button data-session-id="f2">周末路线</button></aside>';
    const panel = document.querySelector("aside");
    window.otherClicks=0;
    const menu = document.querySelector('[aria-label="Open sidebar"]');
    menu.onclick = () => {panel.hidden=!panel.hidden;menu.setAttribute("aria-expanded",String(!panel.hidden));};
    document.querySelector("button").onclick = () => window.otherClicks++;
    window.tapped=[];
  });
  await p.addScriptTag({content:js});
  const drag=(a,x=0)=>p.evaluate(([a,x])=>window.__sharkySidebar(a,x),[a,x]);
  assert.equal(await drag("start"),1);
  assert.equal(await drag("move",.5),1);
  assert.equal(await p.locator("aside").evaluate(el=>el.getBoundingClientRect().x),-145);
  await drag("cancel");
  assert.equal(await p.locator("aside").isHidden(),true);
  await drag("start");
  assert.equal(await drag("finish",1),1);
  assert.equal(await drag("visible"),1);
  assert.equal(await p.locator("aside").evaluate(e=>e.style.transform),"");
  assert.equal(await openSession({id:"f2",title:"周末路线",main:false}),true);
  assert.deepEqual(await p.evaluate(()=>[window.otherClicks,window.tapped.at(-1)]),[0,"f2"]);
  await p.evaluate(()=>{
    document.querySelector("aside").hidden=true;
    document.querySelector('[aria-label="Open sidebar"]').onclick=()=>{};
  });
  assert.equal(await openSession({id:"no-match",title:"不存在"}),"pending");
  assert.equal(await drag("start"),0);
  assert.equal(await drag("finish",1),0);
  await drag("cancel");
  assert.equal(await p.evaluate(()=>window.otherClicks),0);
}

export async function verifyDrawers(open, shot, platform) {
  const html = await readFile("src-tauri/plugins/account-session/src/drawer.html","utf8");
  const page = await open(platform,false,390,844,true);
  const rows = await page.evaluate(()=>window.__reviewRows);
  // The account website and native header cannot be captured in a browser
  // test. Keep the uncovered strip empty. Render the unmodified offline bundle
  // at the same width (86%, capped at 380) and account content height.
  await page.setViewportSize({width:390,height:740});
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="margin:0;background:#040b13"><iframe title="drawer" style="position:absolute;top:0;left:0;border:0;width:min(86%,380px);height:100%"></iframe></body>');
  await page.locator("iframe").evaluate((el,doc)=>el.srcdoc=doc,html);
  const sheet=page.frameLocator("iframe");
  await sheet.locator("h1").waitFor();
  const render = async (kind,data) => {
    await page.locator("iframe").evaluate((el, [kind,data])=>{
      el.style.left=kind==="accounts"?"auto":"0";
      el.style.right=kind==="accounts"?"0":"auto";
      el.contentWindow.drawSharkyPanel(kind,42,data);
    },[kind,data]);
  };
  await render("sessions",null);
  assert.equal(await sheet.locator(".placeholder").count(),5);
  assert.ok(await sheet.locator(".swim").evaluate(el=>el.getAnimations().length===1));
  await shot(page,"review-loading");
  await render("sessions",{error:"读取 Muse 登录信息超时，请稍后重试"});
  await sheet.getByRole("button",{name:"重新读取"}).waitFor();
  assert.match(await sheet.locator("main").innerText(),/超时/);
  const titles=["主聊天","环岛骑行 · 路线与补给","珊瑚观察记录","夜间拍摄参数","岸线地图整理","像素素材清单","本周读书笔记","灯塔 · 夜间值班","海风与潮位","装备清单"];
  const sessions = titles.map((title,i)=>({id:"chat-"+i,title,main:i===0,pinned:i===1||i===2,
    detail:i?"旁聊":"主聊天",unread:i===2||i===4||i===7,when:"12-"+(17-Math.floor(i/3))+" "+(18-i)+":30"}));
  await render("sessions",{items:sessions});
  assert.equal(await sheet.locator(".unread").count(),3);
  assert.equal(await sheet.locator(".pin").count(),2);
  assert.equal(await sheet.locator(".main").count(),1);
  await shot(page,"review-sessions");
  await sheet.getByPlaceholder("搜索对话").fill("补给");
  assert.equal(await sheet.locator(".row").count(),1);
  await render("accounts",{items:rows});
  await sheet.locator("img").first().waitFor();
  assert.equal(await sheet.locator(".row").count(),rows.length);
  assert.equal(await sheet.locator(".avatar img").count(),rows.length);
  assert.equal(await sheet.locator(".active").count(),1);
  assert.equal(await sheet.locator(".warm,.tag:not(.current)").count(),2);
  await shot(page,"review-accounts");
  const onscreen=await page.locator('iframe').boundingBox();
  assert.ok(onscreen.x>50 && Math.abs(onscreen.x+onscreen.width-390)<1);
  await sheet.getByPlaceholder("搜索账号").fill("北极星");
  assert.equal(await sheet.locator(".row").count(),1);
  assert.match(await sheet.locator(".row").innerText(),/需重新登录/);
  await render("accounts",{items:[{title:'<img src="remote">',avatar:"https://example.invalid/no-fetch",state:"unknown"}]});
  assert.equal(await sheet.locator("img").count(),0);
  assert.match(await sheet.locator(".name").innerText(),/<img/);
  await page.close();
}
