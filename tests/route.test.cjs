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
