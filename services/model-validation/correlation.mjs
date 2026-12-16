const finite = n => typeof n === "number" && Number.isFinite(n);
function mean(xs) { return xs.reduce((a,b)=>a+b,0)/xs.length; }
function pearson(x,y) {
  const mx=mean(x), my=mean(y);
  let num=0, dx=0, dy=0;
  for(let i=0;i<x.length;i++){const a=x[i]-mx,b=y[i]-my;num+=a*b;dx+=a*a;dy+=b*b;}
  return dx===0 || dy===0 ? null : num/Math.sqrt(dx*dy);
}
function ranks(xs) {
  const sorted=xs.map((v,i)=>({v,i})).sort((a,b)=>a.v-b.v), out=Array(xs.length);
  for(let i=0;i<sorted.length;) {
    let j=i+1; while(j<sorted.length && sorted[j].v===sorted[i].v) j++;
    const rank=((i+1)+j)/2;
    for(let k=i;k<j;k++) out[sorted[k].i]=rank;
    i=j;
  }
  return out;
}
function coefficientOfDetermination(reference, predicted) {
  if(reference.length < 2) return null;
  const center=mean(reference);
  const total=reference.reduce((sum,value)=>sum+(value-center)**2,0);
  if(total===0) return null;
  const residual=predicted.reduce((sum,value,index)=>sum+(reference[index]-value)**2,0);
  return 1-residual/total;
}
export function evaluateModelPredictions(records,{minPairs=3}={}) {
  if(!Array.isArray(records) || records.length===0) throw new TypeError("records must be a non-empty array");
  if(!Number.isInteger(minPairs) || minPairs < 2) throw new TypeError("minPairs must be an integer >= 2");
  const ids=new Set();
  for(const r of records) {
    if(!r || typeof r.objectId!=="string" || !r.objectId.trim() || ids.has(r.objectId)) throw new TypeError("objectId values must be non-empty and unique");
    ids.add(r.objectId);
    if(!finite(r.referenceScore) || r.referenceScore<0 || r.referenceScore>1) throw new TypeError("referenceScore must be within [0,1]");
    if(!r.predictions || typeof r.predictions!=="object" || Array.isArray(r.predictions)) throw new TypeError("predictions must be a model-score map");
    for(const [model,score] of Object.entries(r.predictions)) if(!model.trim() || !finite(score) || score<0 || score>1) throw new TypeError("model scores must be within [0,1]");
  }
  const models=[...new Set(records.flatMap(r=>Object.keys(r.predictions)))].sort();
  return {schema:"dunesub.model-correlation-report.v1",sampleCount:records.length,models:models.map(model=>{
    const paired=records.filter(r=>finite(r.predictions[model]));
    const ref=paired.map(r=>r.referenceScore), pred=paired.map(r=>r.predictions[model]);
    const errors=pred.map((v,i)=>v-ref[i]);
    const enough=paired.length>=minPairs;
    const p=enough?pearson(ref,pred):null;
    const s=enough?pearson(ranks(ref),ranks(pred)):null;
    const rSquared=enough?coefficientOfDetermination(ref,pred):null;
    return {model,pairedCount:paired.length,coverage:paired.length/records.length,pearsonCorrelation:p,spearmanCorrelation:s,rSquared,mae:paired.length?errors.reduce((a,e)=>a+Math.abs(e),0)/paired.length:null,rmse:paired.length?Math.sqrt(errors.reduce((a,e)=>a+e*e,0)/paired.length):null,status:!enough?"INSUFFICIENT_PAIRED_SAMPLES":p===null||s===null?"UNDEFINED_ZERO_VARIANCE":"MEASURED"};
  })};
}
