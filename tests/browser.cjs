'use strict';
// Playwright browser regression: static app served in-memory; no live network or API credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { parserResponse, terminalResponse, bothDirectionsWarning, retainedWarning } = require('./arrivals-fixture.cjs');
const root = path.resolve(__dirname, '..');
const files = {};
for (const [p, type] of [
  ['index.html','text/html'], ['route.js','text/javascript'], ['app.js','text/javascript'],
  ['style.css','text/css'], ['data/subway.json','application/json'],
]) files['/' + p] = { body: fs.readFileSync(path.join(root,p), 'utf8'), contentType:type+'; charset=utf-8' };
files['/'] = files['/index.html'];
const pairs = [
  ['용답','건대입구','성수','2호선 성수지선','2호선 본선',13],
  ['건대입구','용답','성수','2호선 본선','2호선 성수지선',13],
  ['도림천','문래','신도림','2호선 신정지선','2호선 본선',11],
  ['문래','도림천','신도림','2호선 본선','2호선 신정지선',11],
];
async function run() {
  const browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {})});
  try {
    const context = await browser.newContext({viewport:{width:390,height:844}, deviceScaleFactor:1, isMobile:true, hasTouch:true});
    let arrivals = 'verified', requests = [], releaseLate, seenLate;
    const page = await context.newPage();
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://barota.test') return route.abort();
      if (url.pathname === '/api/arrivals') {
        const params = Object.fromEntries(url.searchParams);
        requests.push(params);
        if (arrivals === 'error') return route.fulfill({status:503});
        if (arrivals === 'parser-unknown' || arrivals === 'parser-verified') {
          return route.fulfill({json:parserResponse(params.station,params.lineId,params.next,arrivals==='parser-verified')});
        }
        if (arrivals === 'commute') {
          const terminal=params.lineId==='1002'?(params.station==='잠실나루'?'강남':'잠실나루'):params.next;
          return route.fulfill({json:terminalResponse(params.station,params.lineId,params.next,[[terminal,params.next,120]])});
        }
        if (arrivals === 'terminal-mixed') return route.fulfill({json:terminalResponse(params.station,params.lineId,params.next,[[params.station,params.next,40],['삼성',params.next,120]])});
        if (arrivals === 'terminal-ambiguous') return route.fulfill({json:terminalResponse(params.station,params.lineId,params.next,[[params.station,params.next,40]])});
        if (arrivals === 'late') await new Promise(resolve => { releaseLate = resolve; seenLate(); });
        const item = {type:'subway', destination:params.next+'행', seconds:300, heading:params.next+' 방면'};
        const items = arrivals === 'verified' ? [item] :
          arrivals === 'unverified' ? [{...item, destination:'미확인 열차', heading:'상행'}] :
          arrivals === 'mixed' ? [{...item,destination:'미확인 열차',heading:'상행'},item] : [];
        return route.fulfill({json:{items,warnings:arrivals==='unverified' ? ['방향 정보 미제공'] : []}});
      }
      const file=files[url.pathname];
      return file ? route.fulfill({status:200,...file}) : route.fulfill({status:404});
    });
    async function start(from,to) {
      await page.goto('https://barota.test/');
      await page.waitForFunction(() => document.getElementById('stationList').options.length > 0);
      await page.locator('#fromInput').fill(from);
      await page.locator('#toInput').fill(to);
      await page.locator('#routeForm button[type=submit]').click();
      await page.waitForFunction(() => !document.getElementById('choiceBar').classList.contains('hidden'));
    }
    const txt = s => page.locator(s).innerText();
    const assertVisibleCard = async () => {
      const dims = await page.locator('#hero').evaluate(el=>({w:el.clientWidth, scroll:el.scrollWidth, viewport:innerWidth}));
      assert.equal(dims.viewport,390);
      assert.ok(dims.scroll<=dims.w+1,'hero card overflows horizontally');
      assert.ok(await page.locator('#nextBtn').isVisible());
      assert.ok((await page.locator('#detail').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))) >= 20);
    };
    async function waitArrival(station,next) {
      await page.waitForFunction(({station,next}) => {
        const st=document.getElementById('liveStatus').textContent;
        return st.includes(station+'역') && st.includes(next+' 방면') && st.includes('기준');
      },{station,next});
      assert.ok(requests.some(x=>x.station===station&&x.next===next&&x.lineId==='1002'));
    }
    // PDF is the original file and uses the browser's native viewer/new tab.
    const pdfUrl = 'https://barota.test/data/seoul-metro-2026-12.pdf';
    const pdf = fs.readFileSync(path.join(root,'data/seoul-metro-2026-12.pdf'));
    let pdfObservedResolve;
    const pdfObserved = new Promise(resolve => { pdfObservedResolve=resolve; });
    await context.route(pdfUrl, async route => {
      await route.fulfill({status:200,contentType:'application/pdf',body:pdf});
      pdfObservedResolve();
    });
    await page.goto('https://barota.test/');
    await page.waitForFunction(() => document.getElementById('stationList').options.length > 0);
    const mapLink = page.getByRole('link',{name:/서울 지하철 노선도/});
    assert.ok(await mapLink.isVisible());
    assert.equal(await mapLink.getAttribute('target'),'_blank');
    assert.equal(await mapLink.getAttribute('rel'),'noopener');
    const mapDims = await mapLink.evaluate(el => {
      const r=el.getBoundingClientRect();
      return {height:r.height,right:r.right,left:r.left,bottom:r.bottom,font:parseFloat(getComputedStyle(el).fontSize),viewport:innerWidth,viewportHeight:innerHeight};
    });
    assert.equal(mapDims.viewport,390);
    assert.ok(mapDims.height>=44 && mapDims.font>=18 && mapDims.left>=0 && mapDims.right<=390 && mapDims.bottom<=mapDims.viewportHeight);
    await page.locator('#fromInput').fill('용답');
    await page.locator('#toInput').fill('건대입구');
    // In headless Chrome PDF can open as a popup or a download; assert the actual PDF request, not its native viewer.
    const pdfRequest = context.waitForEvent('request',{predicate:req=>req.url()===pdfUrl});
    await mapLink.click();
    await pdfRequest;
    await pdfObserved;
    assert.equal(page.url(),'https://barota.test/');
    assert.equal(await page.locator('#fromInput').inputValue(),'용답');
    assert.equal(await page.locator('#toInput').inputValue(),'건대입구');
    await page.locator('#routeForm button[type=submit]').click();
    await page.waitForFunction(() => !document.getElementById('choiceBar').classList.contains('hidden'));
    assert.equal(await txt('#choiceSub'),'약 13분 · 환승 1회');
    await page.locator('#changeBtn').click();
    assert.ok(await page.getByRole('button',{name:'용답 → 건대입구'}).isVisible());
    await page.getByRole('button',{name:'용답 → 건대입구'}).click();
    assert.equal(await txt('#choiceSub'),'약 13분 · 환승 1회');
    for(const other of context.pages()) if(other!==page) await other.close();
    console.log('PASS mobile reference PDF opens without losing route entry or recent route');
    for (const [from,to,junction,first,second,minutes] of pairs) {
      requests=[]; arrivals='verified';
      await start(from,to);
      assert.equal(await txt('#choiceSub'), `약 ${minutes}분 · 환승 1회`);
      assert.equal(await page.locator('#steps li').count(),4);
      assert.ok((await txt('#detail')).includes(first+' '+junction+' 방면 승차'));
      await waitArrival(from,junction);
      await page.locator('#nextBtn').click();
      assert.equal(await txt('#headline'),junction+'역 하차');
      assert.ok((await txt('#detail')).includes(second+' 열차로 갈아타세요'));
      assert.ok((await txt('#detailNote')).includes(to));
      await waitArrival(junction,to);
      await assertVisibleCard();
      await page.locator('#nextBtn').click();
      assert.equal(await txt('#headline'),second+' 승차');
      assert.ok((await txt('#detail')).includes(to+' 방면'));
      await waitArrival(junction,to);
      await page.locator('#nextBtn').click();
      assert.equal(await txt('#headline'),to+'역 하차');
      assert.ok(!(await page.locator('#liveHero').isVisible()));
      console.log('PASS mobile transfer',from,to);
    }
    for(const [from,to] of [['용답','신답'],['뚝섬','건대입구']]) {
      await start(from,to);
      assert.ok((await txt('#choiceSub')).includes('환승 없음'));
      assert.equal(await page.locator('#steps li').count(),2);
      console.log('PASS mobile control',from,to);
    }
    for (const mode of ['unverified','empty','error','mixed']) {
      arrivals='verified';
      await start('건대입구','용답');
      await waitArrival('건대입구','성수');
      arrivals=mode;
      await page.locator('#nextBtn').click();
      await page.waitForFunction(mode => {
        const s=document.getElementById('liveStatus').textContent;
        return mode==='error' ? s.includes('조회 실패') : s.includes('기준');
      },mode);
      if(mode==='mixed') {
        assert.ok((await txt('#etaInfo')).includes('용답행'));
        assert.ok(!(await txt('#etaInfo')).includes('승강장 안내를 확인하세요'));
        assert.ok(!(await txt('#liveResults')).includes('미확인 열차'));
      } else {
        assert.equal(await txt('#eta'),'도착 정보 없음');
        assert.equal(await txt('#etaInfo'),'승강장 안내를 확인하세요.');
        assert.ok((await txt('#liveStatus')).includes('승강장 안내를 확인하세요'));
        assert.ok(!(await txt('#liveResults')).includes('미확인 열차'));
      }
      await assertVisibleCard();
      console.log('PASS mobile live fallback',mode);
    }
    // The actual unchanged Vercel parser can return a directionless train and
    // a both-directions warning. The large card should not show that warning/ETA.
    arrivals='parser-unknown';
    await start('용답','건대입구');
    await waitArrival('용답','성수');
    assert.equal(await txt('#eta'),'도착 정보 없음');
    assert.equal(await txt('#etaInfo'),'승강장 안내를 확인하세요.');
    assert.ok(!(await txt('#liveStatus')).includes(bothDirectionsWarning));
    assert.ok((await txt('#liveStatus')).includes(retainedWarning));
    assert.equal(await txt('#liveResults'),'');
    await assertVisibleCard();
    const hint = await page.locator('#etaInfo').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return {font:parseFloat(getComputedStyle(el).fontSize),top:rect.top,bottom:rect.bottom,height:innerHeight};
    });
    assert.ok(hint.font >= 18 && hint.top >= 0 && hint.bottom <= hint.height, 'platform hint must be readable in the first viewport');
    // Simulate a repeated poll without changing the response. The existing
    // aria-live hero's top arrival card should not be rewritten for identical text.
    await page.evaluate(() => {
      window.hintMutations=0;
      window.hintObserver=new MutationObserver(records=>{window.hintMutations+=records.length;});
      window.hintObserver.observe(document.getElementById('liveHero'),{subtree:true,childList:true,characterData:true});
    });
    const repeat = page.waitForResponse(res=>res.url().includes('/api/arrivals'));
    await page.locator('#refreshBtn').click(); await (await repeat).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(()=>window.hintMutations),0);
    await page.evaluate(()=>window.hintObserver.disconnect());
    console.log('PASS mobile actual parser no direction and stable card');

    arrivals='parser-verified';
    await start('용답','건대입구');
    await waitArrival('용답','성수');
    assert.notEqual(await txt('#eta'),'도착 정보 없음');
    assert.ok((await txt('#etaInfo')).includes('성수행'));
    assert.ok(!(await txt('#etaInfo')).includes('승강장 안내를 확인하세요'));
    assert.ok((await txt('#liveStatus')).includes(retainedWarning));
    console.log('PASS mobile actual parser verified direction');

    arrivals='parser-unknown';
    await start('뚝섬','건대입구');
    await waitArrival('뚝섬','성수');
    assert.equal(await txt('#eta'),'도착 정보 없음');
    assert.ok(!(await txt('#liveStatus')).includes(bothDirectionsWarning));
    assert.ok((await txt('#liveStatus')).includes(retainedWarning));
    assert.equal(await txt('#etaInfo'),'승강장 안내를 확인하세요.');
    console.log('PASS mobile actual parser ordinary mainline');

    arrivals='terminal-mixed';
    await start('성수','건대입구');
    await waitArrival('성수','건대입구');
    assert.ok((await txt('#etaInfo')).includes('삼성행'));
    assert.ok(!(await txt('#liveResults')).includes('성수행'));
    arrivals='terminal-ambiguous';
    await page.locator('#refreshBtn').click();
    await page.waitForFunction(()=>document.getElementById('eta').textContent==='도착 정보 없음');
    assert.equal(await txt('#etaInfo'),'승강장 안내를 확인하세요.');
    await assertVisibleCard();
    console.log('PASS mobile terminal mismatch and ambiguous loop fallback');

    // Existing saved commute flow with fictional endpoints, not device data.
    await page.goto('https://barota.test/');
    await page.evaluate(()=>localStorage.setItem('barotaCommute',JSON.stringify({home:'잠실나루',work:'판교'})));
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('stationList').options.length>0);
    arrivals='commute';
    await page.locator('#toWorkBtn').click();
    assert.ok((await txt('#choiceLabel')).includes('잠실나루 → 판교'));
    await page.waitForFunction(()=>document.getElementById('etaInfo').textContent.includes('강남행'));
    assert.ok((await txt('#choiceSub')).includes('환승 1회'));
    await page.locator('#changeBtn').click();
    await page.locator('#toHomeBtn').click();
    assert.ok((await txt('#choiceLabel')).includes('판교 → 잠실나루'));
    await page.locator('#nextBtn').click();
    await page.waitForFunction(()=>document.getElementById('etaInfo').textContent.includes('잠실나루행'));
    assert.ok((await txt('#choiceSub')).includes('환승 1회'));
    console.log('PASS mobile saved commute both directions');

    // Verified ETA followed by a failed refresh: no stale countdown at a junction.
    arrivals='verified';
    await start('건대입구','용답');
    await waitArrival('건대입구','성수');
    await page.locator('#nextBtn').click();
    await waitArrival('성수','용답');
    assert.ok((await txt('#etaInfo')).includes('용답행'));
    arrivals='error';
    await page.locator('#refreshBtn').click();
    await page.waitForFunction(() => document.getElementById('liveStatus').textContent.includes('조회 실패'));
    assert.equal(await txt('#eta'),'도착 정보 없음');
    assert.equal(await txt('#etaInfo'),'승강장 안내를 확인하세요.');
    assert.equal(await txt('#liveResults'),'');
    assert.ok(!(await txt('#liveStatus')).includes('이전 정보 표시 중'));
    console.log('PASS mobile prior ETA cleared on failure');

    // In-flight prior-leg response after the final alight must not change the destination card.
    arrivals='verified';
    await page.locator('#nextBtn').click();
    await waitArrival('성수','용답');
    arrivals='late';
    const requested = new Promise(resolve => { seenLate=resolve; });
    const responsePromise = page.waitForResponse(res=>res.url().includes('/api/arrivals') && res.url().includes('lineId=1002'));
    await page.locator('#refreshBtn').click();
    await requested;
    await page.locator('#nextBtn').click();
    assert.equal(await txt('#headline'),'용답역 하차');
    assert.ok(!(await page.locator('#liveHero').isVisible()));
    const destinationStatus = await txt('#liveStatus');
    // Release the intercepted late response and let its JSON continuation settle.
    arrivals='verified'; releaseLate();
    const response = await responsePromise; await response.finished();
    await page.evaluate(()=> new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await txt('#liveStatus'),destinationStatus);
    assert.equal(await txt('#liveResults'),'');
    assert.ok(!(await page.locator('#liveHero').isVisible()));
    console.log('PASS mobile late response ignored on final alight');
  } finally { await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
