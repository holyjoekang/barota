'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNetwork } = require('../route.js');
const network = createNetwork(require('../data/subway.json'));

const cases = [
  ['용답', '건대입구', '성수', '2-seongsu', '2-loop', 13],
  ['건대입구', '용답', '성수', '2-loop', '2-seongsu', 13],
  ['도림천', '문래', '신도림', '2-sinjeong', '2-loop', 11],
  ['문래', '도림천', '신도림', '2-loop', '2-sinjeong', 11],
];
for (const [from, to, junction, first, second, minutes] of cases) {
  test(`${from} → ${to}: 2호선 내 환승 1회`, () => {
    const route = network.findRoute(from, to);
    assert.equal(route.transfers, 1);
    assert.equal(route.minutes, minutes); // 기존 역 간 추정치 + 환승 7분
    assert.deepEqual(route.legs.map(l => l.stations), [[from, junction], [junction, to]]);
    assert.deepEqual(route.legs.map(l => l.serviceId), [first, second]);
    assert.deepEqual(route.legs.map(l => l.next), [junction, to]);
    assert.ok(route.legs.every(l => l.lineId === '2' && l.apiId === '1002' && l.line === '2호선'));
  });
}
for (const [from, to, service, minutes] of [
  ['용답','신답','2-seongsu',2], ['뚝섬','건대입구','2-loop',4],
  ['신답','성수','2-seongsu',5], ['성수','용답','2-seongsu',3],
  ['양천구청','신도림','2-sinjeong',5], ['신도림','도림천','2-sinjeong',2],
  // 다른 노선의 기존 운행 모델은 일괄 변경하지 않는다.
  ['강동','마천','5',14], ['강동','하남검단산','5',22],
]) {
  test(`${from} → ${to}: 같은 계통은 환승 없음`, () => {
    const route = network.findRoute(from, to);
    assert.equal(route.transfers, 0);
    assert.equal(route.legs.length, 1);
    assert.equal(route.legs[0].serviceId, service);
    assert.equal(route.minutes, minutes);
  });
}
test('다른 노선 환승은 기존 동작 유지', () => {
  const route = network.findRoute('잠실나루', '판교');
  assert.equal(route.transfers, 1);
  assert.equal(route.minutes, 37);
  assert.deepEqual(route.legs.map(l => l.apiId), ['1002', '1077']);
  assert.equal(route.legs[1].from, '강남');
});
test('지선 환승 비용을 가장 빠른 경로 선택에도 반영', () => {
  const names = ['용답','성수','건대입구'];
  const alternative = createNetwork({
    stations: names.map((name, i) => ({name, lat:37.55, lon:127.05 + i*0.001})),
    lines: [{id:'2', name:'2호선', apiId:'1002'}, {id:'7', name:'7호선', apiId:'1007'}],
    edges: [['용답','성수','2'],['성수','건대입구','2'],['용답','건대입구','7']],
  });
  const route = alternative.findRoute('용답','건대입구');
  assert.equal(route.transfers, 0);
  assert.equal(route.legs[0].lineId, '7');
});

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const { parserResponse, terminalResponse, bothDirectionsWarning, retainedWarning } = require('./arrivals-fixture.cjs');

// Evaluate the unchanged client entry functions with a tiny DOM double. The actual
// browser QA below exercises the entire page including its startup and listeners.
function createLiveClient(leg, response) {
  const nodes = new Map();
  const makeNode = () => {
    let value = '', writes = 0;
    return {
      get textContent() { return value; },
      set textContent(text) { value = text; writes++; },
      get writes() { return writes; },
      classList:{toggle(){}}, append(){}, replaceChildren(){},
    };
  };
  const document = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id,makeNode()); return nodes.get(id); },
    createElement:makeNode,
  };
  const ctx = vm.createContext({
    document, location:{protocol:'https:',href:'https://barota.test/'},
    localStorage:{getItem:()=>null}, fetch:async()=>({
      ok:true, json:async()=>response,
    }), URL, AbortController, setTimeout, clearTimeout, leg, fixtureNetwork:network,
  });
  const source = readFileSync(resolve(__dirname,'../app.js'),'utf8');
  const prefix = source.split('// ---- 이벤트 ----')[0];
  vm.runInContext(prefix + '\nnetwork=fixtureNetwork; view={}; steps=[{leg}]; stepIndex=0;', ctx);
  const refresh = () => vm.runInContext('refresh()',ctx);
  return {nodes,refresh};
}
test('actual parser no-direction response: branch card directs to platform without contradictory warning', async () => {
  const leg = network.findRoute('용답','건대입구').legs[0];
  const response = parserResponse(leg.from,leg.apiId,leg.next);
  assert.equal(response.items[0].heading,'내선');
  assert.ok(response.warnings.includes(bothDirectionsWarning));
  const {nodes,refresh} = createLiveClient(leg,response);
  await refresh();
  assert.equal(nodes.get('eta').textContent,'도착 정보 없음');
  assert.equal(nodes.get('etaInfo').textContent,'승강장 안내를 확인하세요.');
  assert.ok(!nodes.get('liveStatus').textContent.includes(bothDirectionsWarning));
  assert.ok(nodes.get('liveStatus').textContent.includes(retainedWarning));
  const writes = nodes.get('etaInfo').writes;
  await refresh();
  assert.equal(nodes.get('etaInfo').writes,writes,'unchanged live-region prompt should not be written again');
});
test('actual parser verified response: branch still displays the next train', async () => {
  const leg = network.findRoute('용답','건대입구').legs[0];
  const response = parserResponse(leg.from,leg.apiId,leg.next,true);
  assert.equal(response.items[0].heading,'성수 방면');
  const {nodes,refresh} = createLiveClient(leg,response);
  await refresh();
  assert.notEqual(nodes.get('eta').textContent,'도착 정보 없음');
  assert.ok(nodes.get('etaInfo').textContent.includes('성수행'));
  assert.ok(!nodes.get('etaInfo').textContent.includes('승강장 안내를 확인하세요'));
  assert.ok(nodes.get('liveStatus').textContent.includes(retainedWarning));
});
test('actual parser ordinary mainline response: unknown direction cannot establish boardability', async () => {
  const leg = network.findRoute('뚝섬','건대입구').legs[0];
  assert.equal(leg.serviceId,'2-loop');
  const response = parserResponse(leg.from,leg.apiId,leg.next);
  const {nodes,refresh} = createLiveClient(leg,response);
  await refresh();
  assert.equal(nodes.get('eta').textContent,'도착 정보 없음');
  assert.equal(nodes.get('etaInfo').textContent,'승강장 안내를 확인하세요.');
  assert.ok(!nodes.get('liveStatus').textContent.includes(bothDirectionsWarning));
  assert.ok(nodes.get('liveStatus').textContent.includes(retainedWarning));
});

test('reference PDF is original supplied bytes and linked from landing', () => {
  const pdf = readFileSync(resolve(__dirname,'../data/seoul-metro-2026-12.pdf'));
  assert.equal(pdf.length,4563825);
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.equal(require('node:crypto').createHash('sha256').update(pdf).digest('hex'),'cb86b30058c454d14b34e1ab725b282b18714f1ff9eeedcf80cefa79952d21b0');
  const html = readFileSync(resolve(__dirname,'../index.html'),'utf8');
  assert.match(html,/id="seoulMetroMapLink" href="data\/seoul-metro-2026-12\.pdf" target="_blank" rel="noopener"/);
  assert.ok(html.includes('비공식 참고용 노선도 · 2026.12'));
});

for (const [from,to,candidates,expected] of [
  ['성수','건대입구',[['성수','건대입구',40],['삼성','건대입구',120],['성수','뚝섬',20]],'삼성행'],
  ['뚝섬','건대입구',[['성수','성수',40],['삼성','성수',120]],'삼성행'],
  ['성수','건대입구',[['성수','건대입구',40]],null],
  ['성수','건대입구',[['미확인','건대입구',40]],null],
  ['건대입구','뚝섬',[['성수','성수',40],['왕십리','성수',120]],'왕십리행'],
  ['신도림','문래',[['신도림','문래',40],['당산','문래',120]],'당산행'],
  ['대림','문래',[['신도림','신도림',40],['당산','신도림',120]],'당산행'],
  ['뚝섬','한양대',[['성수','한양대',40]],'성수행'], // 명목 순환 종착역은 하차역 뒤에 있음
  ['성수','용답',[['성수','용답',40],['신설동','용답',120]],'신설동행'],
]) {
  test('terminal coverage '+from+' → '+to+' '+(expected||'ambiguous'),async()=>{
    const leg=network.findRoute(from,to).legs[0];
    assert.equal(leg.lineId,'2');
    const response=terminalResponse(leg.from,leg.apiId,leg.next,candidates);
    // The original server still includes the faster mismatched terminal: UI must filter it.
    const {nodes,refresh}=createLiveClient(leg,response);
    await refresh();
    if(expected) {
      assert.ok(nodes.get('etaInfo').textContent.includes(expected));
      assert.notEqual(nodes.get('eta').textContent,'도착 정보 없음');
      assert.equal(nodes.get('etaNext').textContent,'정보 없음');
    }else{
      assert.equal(nodes.get('eta').textContent,'도착 정보 없음');
      assert.equal(nodes.get('etaInfo').textContent,'승강장 안내를 확인하세요.');
    }
  });
}
test('fictional commute legs maintain covered 2호선 alternatives and other line behavior',()=>{
  for (const [from,to] of [['잠실나루','판교'],['판교','잠실나루']]) {
    const route=network.findRoute(from,to);
    assert.equal(route.transfers,1);
    for (const leg of route.legs) {
      const response=terminalResponse(leg.from,leg.apiId,leg.next,[[leg.to,leg.next,120]]);
      assert.equal(network.arrivalCoverage(leg,response.items[0]),'covered');
    }
  }
});
test('contradictory headsign, unknown terminus, and express remain unverified',()=>{
  const leg=network.findRoute('성수','건대입구').legs[0];
  const item={heading:'건대입구 방면',destination:'삼성행',trainLine:'성수행 - 건대입구방면'};
  assert.equal(network.arrivalCoverage(leg,item),'unknown');
  assert.equal(network.arrivalCoverage(leg,{...item,trainLine:'',destination:'미확인행'}),'unknown');
  assert.equal(network.arrivalCoverage(leg,{...item,trainLine:'',express:true}),'unknown');
});
