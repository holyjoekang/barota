'use strict';
// Synthetic Seoul Open Data row -> actual Barota server parser. No live API or credentials.
const { parseSubway } = require('../api/arrivals.js');
const bothDirectionsWarning = '이 노선은 방향 구분 정보가 없어 양방향을 함께 표시합니다';
const retainedWarning = '별도 안내 유지';
function parserResponse(station, lineId, next, knownDirection = false) {
  const row = {
    subwayId: Number(lineId), trainLineNm: knownDirection ? next + '행 - ' + next + '방면' : '성수행',
    updnLine: '내선', arvlCd: 3, barvlDt: 60, bstatnNm: knownDirection ? next : '성수',
  };
  const { trains, warning } = parseSubway({realtimeArrivalList:[row]}, station, lineId, next);
  return {items:trains,warnings:[warning,retainedWarning].filter(Boolean)};
}
function terminalResponse(station, lineId, next, candidates) {
  const rows = candidates.map(([terminal, heading, seconds]) => ({
    subwayId: Number(lineId), trainLineNm: terminal + '행 - ' + heading + '방면',
    updnLine:'내선', arvlCd:3, barvlDt:seconds, bstatnNm:terminal
  }));
  const {trains, warning} = parseSubway({realtimeArrivalList:rows},station,lineId,next);
  return {items:trains,warnings:[warning,retainedWarning].filter(Boolean)};
}
module.exports = { parserResponse, terminalResponse, bothDirectionsWarning, retainedWarning };
