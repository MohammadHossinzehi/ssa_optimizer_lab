'use strict';
const L = require('../src');

const ARG_SETS = [[0, 0], [1, 2], [3, -5], [17, 4], [-100, 7], [2147483647, -1]];

// Run the original and the candidate on several inputs; return the first
// difference, or null when they behave identically.
function differential(original, candidate, fnName = 'f') {
  for (const args of ARG_SETS) {
    const want = L.observe({ functions: [original] }, fnName, args);
    const got = L.observe({ functions: [candidate] }, fnName, args);
    if (want !== got) return { args, want, got };
  }
  return null;
}

module.exports = { L, ARG_SETS, differential };
