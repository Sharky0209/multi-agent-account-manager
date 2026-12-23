import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function verifySidebar(p, openSession) {
  const js = await readFile("src-tauri/src/session_manager/muse_sidebar.js", "utf8");
  await p.setViewportSize({width:390,height:740});
  // This DOM is an intercepted fixture, not a signed-in Muse page.
  await p.evaluate(() => {
    document.body.innerHTML = '<button aria-label="新建对话">+</button>' +
      '<button aria-label="Open sidebar" aria-controls="official" aria-expanded="false">☰</button>' +
      '<aside id="official" hidden style="position:fixed;left:0;top:55px;width:290px;bottom:0">' +
      '<button>主聊天</button><h3>旁聊</h3><button data-session-id="f2">周末路线</button></aside>';
    const panel = document.querySelector("aside");
    window.otherClicks=0;
    window.officialClicks=0;
    const menu = document.querySelector('[aria-label="Open sidebar"]');
    menu.onclick = () => {
      window.officialClicks++;
      panel.hidden=!panel.hidden;
      menu.setAttribute("aria-expanded",String(!panel.hidden));
    };
    document.querySelector("button").onclick = () => window.otherClicks++;
    window.tapped=[];
  });
  await p.addScriptTag({ content: js });
  const drag = (a,x=0) => p.evaluate(([a,x]) => window.__sharkySidebar(a,x,window.__sharkySidebarDocumentNonce),[a,x]);
  // The native bridge sends normalized start coordinates from the full page.
  for (const x of [.05,.5,.86]) {
    assert.equal(await p.evaluate(x=>window.__sharkySidebar("start",0,window.__sharkySidebarDocumentNonce,[x,.55]),x),1);
    await drag("cancel");
  }
  assert.equal(await drag("start"),1);
  const offsets=[];
  for (const ratio of [.25,.5,.75]) {
    assert.equal(await drag("move",ratio),1);
    offsets.push(await p.locator("#official").evaluate(el=>el.getBoundingClientRect().x));
  }
  assert.deepEqual(offsets,[-217.5,-145,-72.5]);
  assert.equal(await drag("visible"),0); // a partially shown real panel still isn't fully open
  await drag("cancel");
  assert.equal(await p.locator("#official").isHidden(),true);
  assert.equal(await p.locator("#official").evaluate(e=>e.style.transform),"");
  await drag("start");
  assert.equal(await drag("finish",1),2);
  assert.equal(await drag("visible"),1);
  assert.equal(await p.locator("#official").evaluate(e=>e.style.transform),"");
  assert.equal(await drag("open"),1); // already open means no second click
  assert.equal(await openSession({id:"f2",title:"周末路线",main:false}),true);
  assert.deepEqual(await p.evaluate(()=>[window.otherClicks,window.officialClicks,window.tapped.at(-1)]),[0,1,"f2"]);
  await p.evaluate(() => {
    document.querySelector("#official button[data-session-id]").remove();
  });
  assert.equal(await drag("visible"),0); // title/footer is not a conversation list
  await p.evaluate(() => {
    const panel=document.querySelector("#official");
    panel.insertAdjacentHTML("beforeend",'<button data-thread-id="f3">另一会话</button>');
    panel.style.transform="translateX(-293px)";
  });
  assert.equal(await drag("visible"),0); // off-canvas valid node cannot count
  await p.evaluate(() => {
    document.querySelector("#official").style.transform="";
    document.body.insertAdjacentHTML("beforeend",'<div id="cover" style="position:fixed;inset:0"></div>');
  });
  assert.equal(await drag("visible"),0); // valid panel under overlay cannot count
  await p.evaluate(() => {
    document.querySelector("#cover").remove();
    document.body.insertAdjacentHTML("beforeend",'<input type="password" />');
  });
  assert.equal(await drag("open"),-2); // sign-in gate, no gesture injection
  await p.evaluate(() => {
    document.querySelector('input[type="password"]').remove();
    document.querySelector("#official").hidden=true;
    const one=document.querySelector('[aria-label="Open sidebar"]');
    one.setAttribute("aria-expanded","false");
    const duplicated=one.cloneNode(true);
    duplicated.onclick=()=>window.otherClicks++;
    one.after(duplicated);
  });
  assert.equal(await drag("open"),0); // ambiguous controls must not be guessed
  assert.equal(await p.evaluate(()=>window.otherClicks),0);
  console.log(JSON.stringify({ suite:"isolated Muse document", results:["three pre-release displacements","cancel and restore","finish using real fixture panel","exact row navigation","no replay click","empty","off-canvas","occluded","login blocked","ambiguous"], realRequests:0, realAccounts:0, offsets }));
}

export async function verifyDrawers(open, shot, platform) {
  const html = await readFile("src-tauri/plugins/account-session/src/drawer.html","utf8");
  const page = await open(platform,false,390,844,true);
  const rows = await page.evaluate(()=>window.__reviewRows);
  // The account website and native header cannot be captured in a browser
  // test. Exercise the offline account page at its native full width.
  await page.setViewportSize({width:390,height:740});
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="margin:0;background:#040b13"><iframe title="drawer" style="position:absolute;top:0;left:0;border:0;width:min(86%,380px);height:100%"></iframe></body>');
  await page.locator("iframe").evaluate((el,doc)=>el.srcdoc=doc,html);
  const sheet=page.frameLocator("iframe");
  await sheet.locator("h1").waitFor();
  const render = async (kind,data) => {
    await page.locator("iframe").evaluate((el, [kind,data])=>{
      el.style.width=kind==="accounts"?"100%":"min(86%,380px)";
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
  assert.equal(await sheet.locator(".warm,.tag:not(.current,.repair)").count(),2);
  assert.equal(await sheet.locator(".tag.repair").count(),rows.filter(r=>!r.current && ["error","auth"].includes(r.state)).length);
  const labels=await sheet.locator(".row").evaluateAll(items=>items.map(item=>item.getAttribute("aria-label")));
  for(const [i,row] of rows.entries()){
    assert.ok(labels[i].includes(row.title) && labels[i].includes(row.label || "待核验"));
    assert.equal(labels[i].includes("已预热"),Boolean(row.warm && !row.current));
  }
  await shot(page,"review-accounts");
  const onscreen=await page.locator('iframe').boundingBox();
  assert.ok(onscreen.x===0 && Math.abs(onscreen.width-390)<1);
  await sheet.getByPlaceholder("搜索账号").fill("北极星");
  assert.equal(await sheet.locator(".row").count(),1);
  assert.match(await sheet.locator(".row").innerText(),/需重新登录/);
  assert.equal(await sheet.locator(".count").textContent(),rows.filter(r=>r.state==="online").length+"/"+rows.length+" 在线");
  await sheet.locator('[data-key="issues"]').click();
  assert.equal(await sheet.locator(".count").textContent(),"1 项待处理");
  await sheet.locator('[data-key="all"]').click();
  // Capture the receiver in place of navigating to a native URL. Filtering
  // must keep the index of the original account, even for a single result.
  await page.locator("iframe").evaluate(el=>{
    el.contentWindow.emit=value=>{ el.dataset.selected=value; };
  });
  await sheet.locator(".row").click();
  assert.equal(await page.locator("iframe").getAttribute("data-selected"),
    String(rows.findIndex(r=>r.title.includes("北极星"))));
  await sheet.getByPlaceholder("搜索账号").fill("不存在的名字");
  await sheet.getByRole("button",{name:"清除搜索"}).click();
  assert.equal(await sheet.locator(".row").count(),rows.length);
  await sheet.locator("[aria-current=true]").click();
  assert.equal(await page.locator("iframe").getAttribute("data-selected"),"close");
  const long=[...rows, {...rows[7],title:"潮汐观测记录与海洋预报 · 2026 长名称",pinned:true,
    detail:"Provider with a very long name",warm:true,avatar:"data:image/png;base64,AA==",initial:"潮"}];
  await render("accounts",{items:long});
  await sheet.locator(".row:last-child img").waitFor({state:"detached"});
  assert.equal(await sheet.locator(".row:last-child .avatar").textContent(),"潮");
  assert.ok((await sheet.locator(".row:last-child").getAttribute("aria-label")).includes(long.at(-1).title));
  for(const [width,height] of [[320,512],[390,740],[844,300]]){
    await page.setViewportSize({width,height});
    const layout=await sheet.locator("main").evaluate(main=>{
      main.scrollTop=main.scrollHeight;
      const box=el=>el.getBoundingClientRect();
      const row=main.querySelector(".row:last-child");
      const status=row.querySelector(".meta b");
      const search=document.querySelector("#account-search");
      return [
        main.scrollWidth<=main.clientWidth+1,
        box(search).bottom<=box(main).top+1 && box(search).top>0,
        box(row).bottom<=box(document.querySelector(".shoal")).top+1,
        box(status).right<=box(row.querySelector(".name")).right+1 && status.scrollWidth<=status.clientWidth+1,
        row.contains(document.elementFromPoint(box(row).left+19,box(row).top+23)),
        [...document.querySelectorAll(".tools")].every(b=>box(b).width>=48 && box(b).height>=48)
      ];
    });
    assert.ok(layout.every(Boolean),width+" drawer "+JSON.stringify(layout));
  }
  await sheet.getByPlaceholder("搜索账号").fill("海盐");
  assert.equal(await sheet.locator("main").evaluate(main=>main.scrollTop),0);
  await render("sessions",{items:sessions});
  assert.equal(await sheet.locator("#account-search input").count(),0);
  assert.equal(await sheet.locator(".main").count(),1);
  await render("accounts",{items:[{title:'<img src="remote">',avatar:"https://example.invalid/no-fetch",state:"unknown"}]});
  assert.equal(await sheet.locator("img").count(),0);
  assert.match(await sheet.locator(".name").innerText(),/<img/);
  await page.close();
}
