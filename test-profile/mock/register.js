// Keep the Hydro test double local to the registration test process.
const Module = require('node:module');
const path = require('node:path');

const mock = path.join(__dirname, 'hydrooj', 'index.js');
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveHydrooj(request, ...args) {
    if (request === 'hydrooj') return mock;
    return resolveFilename.call(this, request, ...args);
};
