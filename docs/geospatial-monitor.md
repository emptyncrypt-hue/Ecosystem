# Geospatial candidate monitor

The monitor is a region-configured screening workflow in the existing
`emptyncrypt-hue/Ecosystem` repository. It looks for two kinds of unverified
candidates:

- **Shallow-water spectral anomalies** in Sentinel-2 L2A imagery. These are
  areas with locally unusual visible-band reflectance inside a water mask; they
  are not confirmed submerged objects.
- **Road-like surface candidates** outside mapped OpenStreetMap road buffers.
  A random-forest classifier is trained from mapped and unmapped pixels in the
  same Sentinel-2 composite. These are not confirmed roads.

Sentinel-2 optical imagery cannot identify arbitrary objects underwater.
Submerged screening is limited to shallow, clear water and is sensitive to
bottom type, turbidity, sunglint, clouds, and seasonal conditions. The road
screen can flag field boundaries, shadows, waterways, and other linear
features. Review every candidate against source imagery and independent
evidence before treating it as a real object or road.

## Data sources

- **Copernicus Data Space STAC** discovers Sentinel-2 Level-2A scenes using the
  `sentinel-2-l2a` collection. The analysis uses Google's
  `COPERNICUS/S2_SR_HARMONIZED` Earth Engine collection.
- **NASA Worldview / GIBS** provides a MODIS true-color WMS link as a
  lower-resolution visual context layer; it is not used to identify objects.
- **Google Earth Engine** runs the cloud-masked spectral screening and
  road-like pixel classifier.
- **OpenStreetMap Overpass** supplies the mapped-road baseline.
- **Lancaster GRID geophysical mapping** is deferred. Its catalog URL and
  collection/schema are not yet identified, so the monitor does not claim to
  ingest it.

Outputs retain source attribution: modified Copernicus Sentinel data, NASA
GIBS imagery, and OpenStreetMap contributors. NASA's requested imagery
acknowledgment is included in each run summary.

## Configure and activate

`config/geospatial-monitor.json` currently has an empty `regions` list. The
scheduled workflow therefore makes no data-source requests and does not
authenticate to Google Cloud until regions and the Earth Engine workload
identity are configured.

Add a region with a unique lowercase ID and a bounding box in
`[west, south, east, north]` order:

```json
{
  "id": "sample-coast",
  "bbox": [-1.25, 50.1, -1.15, 50.2],
  "lookback_days": 30,
  "max_cloud_cover_pct": 40
}
```

The monitor allows at most 20 regions, 5,000 km2 per region, 90 days of
lookback, five degrees on either bbox axis, and 250 features per candidate
type. Add several small regions rather than configuring a global scan.

Configure these repository Actions variables:

- `GEE_PROJECT_ID`: a Google Cloud project registered for Earth Engine, with
  the Earth Engine API enabled.
- `GCP_WIF_PROVIDER`: the existing repository's Google Workload Identity
  Federation provider.
- `GEE_SERVICE_ACCOUNT`: a dedicated service account granted the minimum
  Earth Engine Resource Viewer and Service Usage Consumer permissions
  required for analysis. Its workload identity trust must be restricted to
  this repository and the `main` branch.

The workflow uses GitHub OIDC through `google-github-actions/auth`; it does not
store service-account keys. Runs are scheduled daily at 04:23 UTC and can also
be started with `workflow_dispatch`. They are restricted to `main`. With no
regions or missing identity variables, the readiness step records why the run
is inactive and skips installation, authentication, and all external requests.

Run the local validation tests with:

```powershell
python -m unittest discover -s test -p 'test_submerged_monitor.py' -v
```

When enabled, each run writes `run-summary.json` and `candidates.geojson` to a
GitHub Actions artifact retained for 30 days. It does not commit results,
publish a public map, change DNS, or deploy a service. The Lancaster connector
must remain disabled until its exact catalog endpoint and data schema are
provided.
