import assert from "node:assert/strict";

export async function verifyV93HomeGestures(open, platform) {
  const p = await open(platform, false, 393, 852);
  const cdp = await p.context().newCDPSession(p);
  const launches = () => p.evaluate(() => window.__sharkyCalls.filter(c =>
    c.cmd === "switch_account" && c.args?.revealMuseSidebar === true).map(c => c.args));
  const drag = async (x, y, dx, dy, cancel = false, input = cdp) => {
    const point = (a, b) => [{ x: a, y: b, id: 1 }];
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(x, y) });
    for (const k of [.24,.5,.76,1]) {
      await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(x+dx*k, y+dy*k) });
    }
    await input.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
  };
  const rowPoint = async name => {
    const row = p.locator('[data-switch-uuid="' + name + '"].wx-mob-chat-row');
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const x = Math.max(23, Math.ceil(box.x) + 3), y = Math.round(box.y + box.height / 2);
    assert.ok(x <= 42, JSON.stringify(box));
    assert.equal(await p.evaluate(([x,y]) => document.elementFromPoint(x,y)?.closest(".wx-mob-chat-row")?.dataset.switchUuid, [x,y]), name);
    return { x, y };
  };
  const track = await rowPoint("sample-1");
  await drag(track.x, track.y, -20, 0); // leftwards at the left rail = reject
  await drag(track.x, track.y, 26, 1); // partial = reject
  await drag(track.x, track.y, 96, 1, true); // system/multitouch cancellation = reject
  await drag(90, track.y, 90, 0); // start away from edge = reject
  await drag(track.x, track.y, 12, -75); // vertical scrolling = reject
  assert.deepEqual(await launches(), []);
  const proto = await rowPoint("sample-0");
  await drag(proto.x, proto.y, 95, 4); // protocol-only Muse isn't an official webpage
  const route = await rowPoint("sample-5");
  await drag(route.x, route.y, 95, 4); // dedicated route missing = no attempted switch
  assert.deepEqual(await launches(), []);
  const allowed = await rowPoint("sample-1");
  await drag(allowed.x, allowed.y, 96, -86);
  if (process.env.SHARKY_BASELINE_54FBEB7 === "1") {
    await p.waitForTimeout(220);
    assert.deepEqual(await launches(), []);
    console.log(JSON.stringify({ suite:"v93 message-list gesture",platform, baseline:"54fbeb7",rightwardLandingRequests:0 }));
    await p.close();
    return;
  }
  await p.waitForFunction(() => window.__sharkyCalls.some(x => x.cmd === "switch_account" && x.args?.revealMuseSidebar));
  assert.deepEqual(await launches(), [{ providerId:"muse", uuid:"sample-1", revealMuseSidebar:true }]);
  await p.locator('[data-mobile-tab="contacts"]').click();
  await p.waitForSelector('.mobile-im-shell[data-screen="contacts"]');
  const rail = await p.evaluate(() => window.__sharkyCalls
    .filter(c => c.cmd === "set_muse_message_gesture_area").map(c => c.args.enabled));
  if (platform === "android") assert.deepEqual([rail[0], rail.at(-1)], [true, false]);
  if (platform === "ios") assert.deepEqual(rail, []);
  const body = await p.locator(".mobile-im-body").boundingBox();
  await drag(24, Math.round(body.y + 63), 93, 1);
  assert.equal((await launches()).length, 1); // contacts never opens
  await p.close();
  const g = await open(platform, true, 393, 852);
  const groupInput = await g.context().newCDPSession(g);
  await drag(24, 211, 96, 4, false, groupInput);
  await g.waitForSelector('.sharky-group-screen');
  assert.equal(await g.evaluate(() => window.__sharkyCalls.filter(c => c.args?.revealMuseSidebar).length), 0);
  await g.close();
  console.log(JSON.stringify({ suite:"v93 message-list gesture",platform, cases:10, passed:10,
    input:"Chromium DevTools touch + build UI", nativeIpc:"mock receiving end",
    androidRailLifecycle:platform === "android" ? "enabled only in messages, removed on contacts" : "not invoked",
    realAccounts:0, realSends:0 }));
}
