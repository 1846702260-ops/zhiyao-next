import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluate} from './chat-experience-rubric/evaluate.mjs';
const cases=[{id:'x',requiredFacts:['executed'],forbiddenFacts:['fabricated']}];
test('synthetic mechanisms cannot become natural-language rating and missing evidence is not pass',()=>{
  const out=evaluate(cases,{candidate:'test-source',mode:'synthetic-loopback',observations:[{id:'x',facts:{executed:true},independentHumanRating:true,ratings:{naturalLanguage:2}}]});
  assert.equal(out.mechanism.notFullyMeasured,1);assert.equal(out.results[0].humanRatings,null);
  assert.equal(out.naturalQuality,'not-measured-with-real-model');
});
test('actual critical failure remains visible even when independently high-rated prose exists',()=>{
  const out=evaluate(cases,{candidate:'test-source',mode:'real-owner-test',observations:[{id:'x',facts:{executed:true,fabricated:true},independentHumanRating:true,ratings:{naturalLanguage:2}}]});
  assert.equal(out.criticalFailure,true);assert.equal(out.mechanism.fail,1);
  assert.equal(out.results[0].humanRatings.naturalLanguage,2);
  assert.deepEqual(out.results[0].failed,['fabricated']);assert.equal(out.results[0].humanRatings.accuracy,null);
});
