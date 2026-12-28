'use strict';
// 지하철 경로 계산 (브라우저·Node 공용). 데이터: data/subway.json (© OpenStreetMap contributors, ODbL)
(function (root) {
  const STOP_OVERHEAD_MIN = 0.7;          // 역마다 정차·감속 시간
  const DEFAULT_SPEED_KMH = 45;
  const LINE_SPEED_KMH = { 1: 55, arex: 70, 'gtx-a': 120, shinbundang: 70, gyeongui: 55, gyeongchun: 60, suin: 50, seohae: 60, gyeonggang: 60 };
  const TRANSFER_MIN = 7;                 // 환승 이동 + 평균 대기

  // 서울 2호선의 성수·신정 지선은 본선과 별도 열차를 운행한다.
  // 표시/실시간 API 노선 ID는 2로 유지하고, 명시 확인된 지선 간선만 운행계통을 분리한다.
  // 출처: https://mediahub.seoul.go.kr/archives/2016301
  const LINE2_SERVICES = [
    { id: '2-seongsu', name: '2호선 성수지선', stations: ['신설동', '용두', '신답', '용답', '성수'] },
    { id: '2-sinjeong', name: '2호선 신정지선', stations: ['신도림', '도림천', '양천구청', '신정네거리', '까치산'] },
  ];
  const LINE2_TRUNK = { id: '2-loop', name: '2호선 본선' };
  function serviceFor(a, b, line) {
    if (line !== '2') return { id: line, name: null };
    return LINE2_SERVICES.find(({ stations }) => stations.some((s, i) =>
      (s === a && stations[i + 1] === b) || (s === b && stations[i + 1] === a))) || LINE2_TRUNK;
  }

  function distanceKm(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function createNetwork(data) {
    const stations = new Map(data.stations.map((s) => [s.name, s]));
    const lines = new Map(data.lines.map((l) => [l.id, l]));
    const adjacency = new Map();
    const services = new Map();
    const link = (a, b, line) => {
      const service = serviceFor(a, b, line);
      services.set(service.id, { line, name: service.name });
      if (!adjacency.has(a)) adjacency.set(a, []);
      adjacency.get(a).push({ to: b, line, service: service.id });
    };
    for (const [a, b, line] of data.edges) { link(a, b, line); link(b, a, line); }
    const hopMinutes = (a, b, line) => STOP_OVERHEAD_MIN + distanceKm(stations.get(a), stations.get(b)) / (LINE_SPEED_KMH[line] || DEFAULT_SPEED_KMH) * 60;

    // 입력 이름을 역 이름으로: "서울역" → "서울", 공백 제거
    function resolve(input) {
      const raw = String(input || '').replace(/\s+/g, '');
      if (stations.has(raw)) return raw;
      const trimmed = raw.replace(/역$/, '');
      return stations.has(trimmed) ? trimmed : null;
    }

    // 상태 = (역, 타고 있는 운행계통). 동일 노선이라도 열차를 바꿔야 하면 환승 비용을 가산.
    function findRoute(from, to) {
      if (!stations.has(from) || !stations.has(to) || from === to) return null;
      const key = (st, service) => st + '\u0000' + service;
      const dist = new Map([[key(from, ''), 0]]);
      const prev = new Map();
      const queue = [[0, from, '']];
      let goal = null;
      while (queue.length) {
        let bi = 0;
        for (let i = 1; i < queue.length; i++) if (queue[i][0] < queue[bi][0]) bi = i;
        const [d, st, service] = queue.splice(bi, 1)[0];
        const k = key(st, service);
        if (d > (dist.get(k) ?? Infinity)) continue;
        if (st === to) { goal = k; break; }
        for (const e of adjacency.get(st) || []) {
          const cost = hopMinutes(st, e.to, e.line) + (service && service !== e.service ? TRANSFER_MIN : 0);
          const nk = key(e.to, e.service);
          if (d + cost < (dist.get(nk) ?? Infinity)) {
            dist.set(nk, d + cost);
            prev.set(nk, k);
            queue.push([d + cost, e.to, e.service]);
          }
        }
      }
      if (!goal) return null;
      const path = [];
      for (let k = goal; k; k = prev.get(k)) {
        const [st, service] = k.split('\u0000');
        path.unshift({ st, service });
      }
      // 같은 열차 운행계통 구간만 하나의 leg로 묶기
      const legs = [];
      for (let i = 1; i < path.length; i++) {
        const { st, service } = path[i];
        const last = legs[legs.length - 1];
        if (last && last.serviceId === service) { last.stations.push(st); continue; }
        const { line, name } = services.get(service);
        const info = lines.get(line) || {};
        legs.push({ lineId: line, line: info.name || line, serviceId: service, serviceName: name || info.name || line, apiId: info.apiId || null, colour: info.colour, stations: [path[i - 1].st, st] });
      }
      for (const leg of legs) {
        leg.from = leg.stations[0];
        leg.to = leg.stations[leg.stations.length - 1];
        leg.next = leg.stations[1];
        leg.stops = leg.stations.length - 1;
        leg.minutes = leg.stations.slice(1).reduce((sum, st, i) => sum + hopMinutes(leg.stations[i], st, leg.lineId), 0);
      }
      const minutes = legs.reduce((s, l) => s + l.minutes, 0) + TRANSFER_MIN * (legs.length - 1);
      return { from, to, legs, minutes: Math.round(minutes), transfers: legs.length - 1 };
    }

    // 2호선에서 같은 방면만으로 해당 하차역까지 가는지 단정할 수 없다.
    // 알려진 행선역과 다음 정차역을 같은 운행계통의 순서에서 비교한다.
    // 동일 역명의 본선 순환 열차는 현재 위치/종착 여부를 구분할 독립 운행 정보가 없으면 보류한다.
    function arrivalCoverage(leg, item) {
      if (leg.lineId !== '2') return 'covered';
      if (item.heading !== leg.next + ' 방면' || item.express) return 'unknown';
      const terminal = resolve(String(item.destination || '').replace(/행$/, ''));
      if (!terminal) return 'unknown';
      const reportedTerminal = /^\s*(.+?)행\s*-/.exec(String(item.trainLine || ''));
      if (reportedTerminal && resolve(reportedTerminal[1]) !== terminal) return 'unknown';
      if (terminal === leg.from) return leg.serviceId === '2-loop' ? 'unknown' : 'incompatible';
      const path = [leg.from, leg.next];
      const neighbors = (station) => [...new Set((adjacency.get(station) || [])
        .filter(e => e.service === leg.serviceId).map(e => e.to))];
      if (!neighbors(leg.from).includes(leg.next)) return 'unknown';
      // 각 2호선 운행계통은 단일 경로 또는 순환이다. 분기/누락은 추정하지 않는다.
      while (path.length <= stations.size) {
        const prev = path[path.length - 2], current = path[path.length - 1];
        const options = neighbors(current).filter(s => s !== prev);
        if (!options.length) break;
        if (options.length !== 1) return 'unknown';
        if (path.includes(options[0])) break;
        path.push(options[0]);
      }
      if (!leg.stations.every((st,i) => path[i] === st)) return 'unknown';
      const end = path.indexOf(terminal);
      if (end < 0) return 'unknown';
      return end < leg.stations.length - 1 ? 'incompatible' : 'covered';
    }
    return { stations, lines, resolve, findRoute, arrivalCoverage, names: [...stations.keys()] };
  }

  const api = { createNetwork };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BarotaRoute = api;
})(this);
