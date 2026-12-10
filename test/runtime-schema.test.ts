import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from '../src/runtimes/schema.ts';

const PLAN = {
  type: 'object',
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      minItems: 1,
      items: { type: 'object', required: ['id', 'deps'], properties: { id: { type: 'string' }, deps: { type: 'array', items: { type: 'string' } }, kind: { enum: ['code', 'docs'] } } },
    },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    count: { type: 'integer' },
    version: { const: 2 },
    note: { type: ['string', 'null'] },
  },
};

test('validate: a valid value has no errors', () => {
  assert.deepEqual(validate({ tasks: [{ id: 'T1', deps: [], kind: 'code' }], confidence: 0.5, count: 3, version: 2, note: null }, PLAN), []);
});

test('validate: wrong type names the path', () => {
  assert.deepEqual(validate({ tasks: [{ id: 1, deps: [] }] }, PLAN), ['$.tasks[0].id: expected string, got number']);
});

test('validate: missing required', () => {
  assert.deepEqual(validate({}, PLAN), ['$: missing required "tasks"']);
});

test('validate: enum, minItems, minimum, maximum, integer, const', () => {
  assert.deepEqual(validate({ tasks: [{ id: 'T1', deps: [], kind: 'x' }] }, PLAN), ['$.tasks[0].kind: expected one of ["code","docs"], got "x"']);
  assert.deepEqual(validate({ tasks: [] }, PLAN), ['$.tasks: expected at least 1 items, got 0']);
  assert.deepEqual(validate({ tasks: [{ id: 'a', deps: [] }], confidence: -1 }, PLAN), ['$.confidence: expected >= 0, got -1']);
  assert.deepEqual(validate({ tasks: [{ id: 'a', deps: [] }], confidence: 2 }, PLAN), ['$.confidence: expected <= 1, got 2']);
  assert.deepEqual(validate({ tasks: [{ id: 'a', deps: [] }], count: 1.5 }, PLAN), ['$.count: expected integer, got number']);
  assert.deepEqual(validate({ tasks: [{ id: 'a', deps: [] }], version: 3 }, PLAN), ['$.version: expected 2, got 3']);
});

test('validate: type lists accept any listed type', () => {
  assert.deepEqual(validate({ tasks: [{ id: 'a', deps: [] }], note: 'x' }, PLAN), []);
  assert.deepEqual(validate({ tasks: [{ id: 'a', deps: [] }], note: 1 }, PLAN), ['$.note: expected string or null, got number']);
});

test('validate: odd values and unknown keywords never throw', () => {
  assert.deepEqual(validate([], { type: 'object' }), ['$: expected object, got array']);
  assert.deepEqual(validate(null, { type: 'object', required: ['a'] }), ['$: expected object, got null']);
  assert.deepEqual(validate('s', { type: 'object', properties: { a: { type: 'string' } } }), ['$: expected object, got string']);
  assert.deepEqual(validate({}, { type: 'object', patternProperties: { x: {} }, additionalProperties: false }), []);
  assert.deepEqual(validate({ a: 1 }, {}), []);
});
