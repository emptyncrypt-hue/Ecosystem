import test from "node:test";
import assert from "node:assert/strict";
import { evaluateModelPredictions } from "../services/model-validation/correlation.mjs";

test("reports Pearson, tie-aware Spearman and R-squared per model",()=>{
 const rows=[
  {objectId:"obj-1",referenceScore:0.1,predictions:{sonarA:0.2,visionB:0.9}},
  {objectId:"obj-2",referenceScore:0.2,predictions:{sonarA:0.3,visionB:0.8}},
  {objectId:"obj-3",referenceScore:0.3,predictions:{sonarA:0.4,visionB:0.7}},
  {objectId:"obj-4",referenceScore:0.4,predictions:{sonarA:0.5,visionB:0.6}}
 ];
 const report=evaluateModelPredictions(rows);
 assert.equal(report.schema,"dunesub.model-correlation-report.v1");
 assert.equal(report.models.length,2);
 assert.equal(report.models[0].pearsonCorrelation,1);
 assert.equal(report.models[0].spearmanCorrelation,1);
 assert.ok(Math.abs(report.models[0].rSquared-0.2)<1e-12);
 assert.equal(report.models[0].status,"MEASURED");
 assert.ok(report.models[1].pearsonCorrelation<0);
 assert.ok(report.models[1].rSquared<0);
});
test("reports perfect fit and does not invent R-squared for a constant reference",()=>{
 const perfect=evaluateModelPredictions([.1,.2,.3].map((v,i)=>({objectId:String(i),referenceScore:v,predictions:{m:v}})));
 assert.equal(perfect.models[0].rSquared,1);
 const constant=evaluateModelPredictions([.5,.5,.5].map((v,i)=>({objectId:String(i),referenceScore:v,predictions:{m:.5}})));
 assert.equal(constant.models[0].rSquared,null);
 assert.equal(constant.models[0].status,"UNDEFINED_ZERO_VARIANCE");
});
test("does not invent a coefficient with too few pairs or zero variance",()=>{
 const small=evaluateModelPredictions([{objectId:"a",referenceScore:.2,predictions:{m:.2}},{objectId:"b",referenceScore:.3,predictions:{m:.3}}]);
 assert.equal(small.models[0].pearsonCorrelation,null);
 assert.equal(small.models[0].rSquared,null);
 assert.equal(small.models[0].status,"INSUFFICIENT_PAIRED_SAMPLES");
 const flat=evaluateModelPredictions([.1,.2,.3].map((v,i)=>({objectId:String(i),referenceScore:v,predictions:{m:.5}})));
 assert.equal(flat.models[0].pearsonCorrelation,null);
 const expected=1-((.4**2+.3**2+.2**2)/(.1**2+.0**2+.1**2));
 assert.ok(Math.abs(flat.models[0].rSquared-expected)<1e-12,
   `expected R-squared ${expected}, received ${flat.models[0].rSquared}`);
 assert.equal(flat.models[0].status,"UNDEFINED_ZERO_VARIANCE");
});
test("rejects malformed, duplicate, or out-of-range observations and invalid minPairs",()=>{
 assert.throws(()=>evaluateModelPredictions([{objectId:"x",referenceScore:1.2,predictions:{m:.2}}]));
 assert.throws(()=>evaluateModelPredictions([{objectId:"x",referenceScore:.2,predictions:{m:.2}},{objectId:"x",referenceScore:.3,predictions:{m:.3}}]));
 assert.throws(()=>evaluateModelPredictions([{objectId:"x",referenceScore:.2,predictions:{m:.2}}],{minPairs:1}));
});
