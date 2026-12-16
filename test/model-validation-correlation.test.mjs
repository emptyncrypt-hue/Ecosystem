import test from "node:test";
import assert from "node:assert/strict";
import { evaluateModelPredictions } from "../services/model-validation/correlation.mjs";

test("reports Pearson and tie-aware Spearman correlation per model",()=>{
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
 assert.equal(report.models[0].status,"MEASURED");
 assert.ok(report.models[1].pearsonCorrelation<0);
});
test("does not invent a coefficient with too few pairs or zero variance",()=>{
 const small=evaluateModelPredictions([{objectId:"a",referenceScore:.2,predictions:{m:.2}},{objectId:"b",referenceScore:.3,predictions:{m:.3}}]);
 assert.equal(small.models[0].pearsonCorrelation,null);
 assert.equal(small.models[0].status,"INSUFFICIENT_PAIRED_SAMPLES");
 const flat=evaluateModelPredictions([.1,.2,.3].map((v,i)=>({objectId:String(i),referenceScore:v,predictions:{m:.5}})));
 assert.equal(flat.models[0].pearsonCorrelation,null);
 assert.equal(flat.models[0].status,"UNDEFINED_ZERO_VARIANCE");
});
test("rejects malformed, duplicate, or out-of-range observations",()=>{
 assert.throws(()=>evaluateModelPredictions([{objectId:"x",referenceScore:1.2,predictions:{m:.2}}]));
 assert.throws(()=>evaluateModelPredictions([{objectId:"x",referenceScore:.2,predictions:{m:.2}},{objectId:"x",referenceScore:.3,predictions:{m:.3}}]));
});
