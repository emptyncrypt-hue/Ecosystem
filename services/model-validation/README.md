# Standardized multi-model validation

This module evaluates model score agreement against independently adjudicated reference scores for a shared set of object IDs. It is suitable for sonar, acoustic, optical, or other submerged-object detection pipelines when the dataset includes a trusted reference annotation.

## Input contract

Each record contains a unique `objectId`, a `referenceScore` in [0,1], and a map of model daemon IDs to scores in [0,1]. Missing model predictions are excluded pairwise and reflected in coverage. Ground-truth labels must be produced independently of the models being evaluated.

## Metrics

- Pearson r: linear association between model scores and reference scores.
- Spearman rho: rank association, using average ranks for ties.
- MAE and RMSE: score error magnitude; correlation alone is not accuracy.
- Coverage and paired sample count: prevent a model with sparse output from appearing comparable.

A coefficient is withheld when fewer than three paired samples exist or either vector has zero variance. Correlation is not a probability, calibration score, causal claim, or proof of detection correctness. Production acceptance thresholds must be set using a representative, independently labelled validation corpus and documented false-positive/false-negative costs.

The report does not call external AI models, infer submerged-object identities, or claim any model has passed. It provides a deterministic scoring layer for standardized testing services to ingest per-model outputs.
