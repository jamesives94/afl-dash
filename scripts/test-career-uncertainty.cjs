const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/careerUncertainty.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText,{exports:exportsObject});
const view=exportsObject.careerRatingView;
test('next-season outcomes use the AFL career horizon one probabilities only',()=>{
  const outcomes=exportsObject.careerNextSeasonOutcomes;
  const result=outcomes([{horizon:0,isActual:true,league:'AFL',AA:0,Games:150},
    {horizon:3,isActual:false,league:'AFL',AA:.6,Games:.3},{horizon:1,isActual:false,league:'AFL',AA:.08,Games:.85}]);
  assert.equal(result.AA,.08);assert.equal(result.Games,.85);
  assert.equal(outcomes([{horizon:2,isActual:false,league:'AFL',AA:.2,Games:.6}]).AA,null);
  assert.equal(outcomes([{horizon:1,isActual:false,league:'AFLW',AA:.2,Games:.6}]).Games,null);
  assert.equal(outcomes([{horizon:1,isActual:false,league:'AFL',AA:0,Games:120}]).AA,0);
  assert.equal(outcomes([{horizon:1,isActual:false,league:'AFL',AA:0,Games:120}]).Games,null);
});
test('historical horizon one never shadows next season, including when its rating is hidden',()=>{
  const outcomes=exportsObject.careerNextSeasonOutcomes;
  const historical={horizon:1,isActual:true,league:'AFL',AA:0,Games:1};
  const projected={horizon:1,isActual:false,league:'AFL',AA:.08,Games:.45,estimate:null};
  const result=outcomes([historical,projected]);
  assert.equal(result.AA,.08);assert.equal(result.Games,.45);
  assert.equal(outcomes([historical]).AA,null);
  assert.equal(outcomes([historical]).Games,null);
});
test('optimistic horizons convert final-season years without changing legacy year counts',()=>{
  const horizon=exportsObject.careerOptimisticHorizon;
  assert.equal(horizon(2029,2026,3),3);
  assert.equal(horizon(2034,2026,8),8);
  assert.equal(horizon(6,2026,3),6);
  assert.equal(horizon(2025,2026,3),0);
  assert.equal(horizon(2029,null,3),3);
  assert.equal(horizon(null,2026,3),3);
});
test('unsupported bands retain the point under every scenario and never fabricate bound lines',()=>{
  for(const outlook of ['neutral','optimistic','pessimistic']) {
    const r=view({estimate:10,lower:8,upper:12,Pessimistic:8,Optimistic:12,BandStatus:'uncalibrated'},outlook);
    assert.equal(r.estimate,10);assert.equal(r.lower,null);assert.equal(r.upper,null);
    assert.equal(r.optimistic,null);assert.equal(r.pessimistic,null);assert.equal(r.status,'uncalibrated');
  }
});
test('calibrated intervals preserve their endpoints and coverage',()=>{
  const r=view({estimate:10,lower:8,upper:12,BandStatus:'calibrated',NominalCoverage:.8},'optimistic');
  assert.equal(r.estimate,12);assert.equal(r.lower,8);assert.equal(r.upper,12);assert.equal(r.nominalCoverage,.8);
});
test('hidden or invalid intervals cannot become visible as zero or a legacy band',()=>{
  assert.equal(view({estimate:null,lower:8,upper:12,BandStatus:'forecast_not_displayed'}).estimate,null);
  assert.equal(view({estimate:10,lower:12,upper:8,BandStatus:'calibrated'}).lower,null);
  assert.equal(view({estimate:0,lower:null,upper:null,BandStatus:'uncalibrated'}).estimate,0);
  assert.equal(view({estimate:10,lower:8,upper:12}).lower,null);
  assert.equal(view({estimate:10,lower:8,upper:12},'neutral',true).lower,8);
});
