'use strict';
// Public API.
module.exports = {
  ...require('./ir'),
  ...require('./interp'),
  ...require('./cfg'),
  ...require('./dominators'),
  ...require('./liveness'),
  ...require('./ssa'),
  ...require('./destruct'),
  ...require('./pipeline'),
  ...require('./gen'),
  ...require('./passes/sccp'),
  ...require('./passes/copyprop'),
  ...require('./passes/gvn'),
  ...require('./passes/dce'),
  ...require('./passes/simplifycfg'),
};
