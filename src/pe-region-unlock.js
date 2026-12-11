#!/usr/bin/env node
'use strict';

// Single source of truth: the PE64 analyzer lives in the packaged payload so
// both the Windows builder and the in-app Context Meter CLI unlocker can use
// the exact same implementation.
module.exports = require('../vendor/hakimi/payload/dist/pe-region-unlock.js');