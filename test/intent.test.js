import { test } from 'node:test';
import assert from 'node:assert/strict';
import { infer } from '../src/intent.js';

test('классификация вопросов за пределами обучающих фраз', () => {
  assert.equal(infer('Какие показатели поменялись после миграции?'), 'impact');
  assert.equal(infer('Укажи выпавшие из выборки строки с идентификаторами'), 'evidence');
  assert.equal(infer('Какой из вариантов исправления принят?'), 'repair');
  assert.equal(infer('Привет'), null);
});
