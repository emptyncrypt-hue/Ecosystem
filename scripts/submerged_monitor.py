#!/usr/bin/env python3
"""Screen configured regions for shallow-water and unmapped-road candidates."""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = ROOT / "config" / "geospatial-monitor.json"
CDSE_STAC_SEARCH = "https://stac.dataspace.copernicus.eu/v1/search"
NASA_GIBS_WMS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"
OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter"
EE_COLLECTION = "COPERNICUS/S2_SR_HARMONIZED"
MAX_REGIONS = 20
MAX_REGION_AREA_KM2 = 5000
MAX_FEATURES_PER_CLASS = 250
MAX_HTTP_BYTES = 12 * 1024 * 1024
REGION_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
ROAD_CLASSES = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|track"


class MonitorError(Exception):
    pass


def _finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_config(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        raise MonitorError("Geospatial monitor config must use schema_version 1.")
    regions = data.get("regions")
    if not isinstance(regions, list) or len(regions) > MAX_REGIONS:
        raise MonitorError(f"regions must be a list of at most {MAX_REGIONS} configured AOIs.")
    analysis = data.get("analysis", {})
    if not isinstance(analysis, dict):
        raise MonitorError("analysis must be an object.")
    anomaly_zscore = analysis.get("water_anomaly_zscore", 2.5)
    minimum_pixels = analysis.get("minimum_component_pixels", 6)
    maximum_features = analysis.get("maximum_features_per_class", MAX_FEATURES_PER_CLASS)
    if not _finite_number(anomaly_zscore) or not 1.5 <= anomaly_zscore <= 5:
        raise MonitorError("water_anomaly_zscore must be between 1.5 and 5.")
    if not isinstance(minimum_pixels, int) or isinstance(minimum_pixels, bool) or not 3 <= minimum_pixels <= 100:
        raise MonitorError("minimum_component_pixels must be an integer from 3 to 100.")
    if not isinstance(maximum_features, int) or isinstance(maximum_features, bool) or not 1 <= maximum_features <= MAX_FEATURES_PER_CLASS:
        raise MonitorError(f"maximum_features_per_class must be an integer from 1 to {MAX_FEATURES_PER_CLASS}.")

    normalized_regions = []
    seen = set()
    for region in regions:
        if not isinstance(region, dict):
            raise MonitorError("Each region must be an object.")
        identifier = region.get("id")
        if not isinstance(identifier, str) or not REGION_ID.fullmatch(identifier) or identifier in seen:
            raise MonitorError("Region IDs must be unique lowercase slugs of at most 48 characters.")
        seen.add(identifier)
        bbox = region.get("bbox")
        if not isinstance(bbox, list) or len(bbox) != 4 or not all(_finite_number(value) for value in bbox):
            raise MonitorError(f"Region {identifier} bbox must be [west, south, east, north].")
        west, south, east, north = bbox
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            raise MonitorError(f"Region {identifier} bbox coordinates are out of range or reversed.")
        width_km = (east - west) * 111.32 * max(0.01, math.cos(math.radians((south + north) / 2)))
        height_km = (north - south) * 110.57
        if east - west > 5 or north - south > 5:
            raise MonitorError(f"Region {identifier} bbox cannot span more than five degrees per axis.")
        if width_km * height_km > MAX_REGION_AREA_KM2:
            raise MonitorError(f"Region {identifier} exceeds the {MAX_REGION_AREA_KM2} km2 per-run area limit.")
        lookback_days = region.get("lookback_days", 30)
        cloud_cover = region.get("max_cloud_cover_pct", 60)
        if not isinstance(lookback_days, int) or isinstance(lookback_days, bool) or not 1 <= lookback_days <= 90:
            raise MonitorError(f"Region {identifier} lookback_days must be from 1 to 90.")
        if not _finite_number(cloud_cover) or not 0 <= cloud_cover <= 80:
            raise MonitorError(f"Region {identifier} max_cloud_cover_pct must be from 0 to 80.")
        normalized_regions.append({
            "id": identifier,
            "bbox": [float(value) for value in bbox],
            "lookback_days": lookback_days,
            "max_cloud_cover_pct": float(cloud_cover),
        })

    return {
        "schema_version": 1,
        "regions": normalized_regions,
        "analysis": {
            "water_anomaly_zscore": float(anomaly_zscore),
            "minimum_component_pixels": minimum_pixels,
            "maximum_features_per_class": maximum_features,
        },
    }


def load_config(path: Path = DEFAULT_CONFIG) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise MonitorError(f"Could not read geospatial monitor config: {path}") from error
    return validate_config(data)


def readiness(config: dict[str, Any], env: dict[str, str]) -> tuple[bool, str]:
    if not config["regions"]:
        return False, "No AOIs configured; scheduled analysis remains inactive."
    missing = [name for name in ("GEE_PROJECT_ID", "GCP_WIF_PROVIDER", "GEE_SERVICE_ACCOUNT") if not env.get(name)]
    if missing:
        return False, "Missing GitHub variables: " + ", ".join(missing) + "."
    return True, "AOIs and Earth Engine workload identity are configured."


def _decode_json(response, host: str, max_bytes: int = MAX_HTTP_BYTES) -> Any:
    declared = response.headers.get("Content-Length")
    if declared and declared.isdigit() and int(declared) > max_bytes:
        raise MonitorError(f"{host} returned an oversized response.")
    content = response.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise MonitorError(f"{host} returned an oversized response.")
    try:
        return json.loads(content.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise MonitorError(f"{host} returned invalid JSON.") from error


def request_json(url: str, payload: dict[str, Any] | None = None) -> Any:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise MonitorError("Geospatial source requests must use HTTPS.")
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/geo+json, application/json", "User-Agent": "Ecosystem-Geospatial-Monitor/1.0"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    request = Request(url, data=body, headers=headers, method="POST" if body is not None else "GET")
    try:
        with urlopen(request, timeout=30) as response:
            return _decode_json(response, parsed.hostname)
    except HTTPError as error:
        raise MonitorError(f"{parsed.hostname} returned HTTP {error.code}.") from error
    except (URLError, TimeoutError, OSError) as error:
        raise MonitorError(f"Request to {parsed.hostname} failed.") from error


def search_sentinel_items(
    region: dict[str, Any],
    start: datetime,
    end: datetime,
    fetch_json=request_json,
) -> list[dict[str, Any]]:
    payload = {
        "collections": ["sentinel-2-l2a"],
        "bbox": region["bbox"],
        "datetime": f"{start.isoformat().replace('+00:00', 'Z')}/{end.isoformat().replace('+00:00', 'Z')}",
        "limit": 100,
    }
    data = fetch_json(CDSE_STAC_SEARCH, payload)
    features = data.get("features") if isinstance(data, dict) else None
    if not isinstance(features, list):
        raise MonitorError("Copernicus STAC returned an invalid item collection.")
    items = []
    for item in features[:100]:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        properties = item.get("properties")
        if not isinstance(properties, dict):
            continue
        cloud = properties.get("eo:cloud_cover")
        if cloud is not None and (not _finite_number(cloud) or cloud > region["max_cloud_cover_pct"]):
            continue
        items.append({
            "id": item["id"],
            "datetime": properties.get("datetime"),
            "cloud_cover_pct": cloud,
        })
    return items


def worldview_context_url(region: dict[str, Any], day: str) -> str:
    west, south, east, north = region["bbox"]
    query = urlencode({
        "SERVICE": "WMS",
        "VERSION": "1.1.1",
        "REQUEST": "GetMap",
        "LAYERS": "MODIS_Terra_CorrectedReflectance_TrueColor",
        "TIME": day,
        "SRS": "EPSG:4326",
        "BBOX": f"{west},{south},{east},{north}",
        "WIDTH": "512",
        "HEIGHT": "512",
        "FORMAT": "image/png",
        "TRANSPARENT": "true",
    })
    return f"{NASA_GIBS_WMS}?{query}"


def fetch_osm_roads(region: dict[str, Any]) -> list[dict[str, Any]]:
    west, south, east, north = region["bbox"]
    query = (
        f"[out:json][timeout:25];way[highway~\"^({ROAD_CLASSES})$\"]"
        f"({south},{west},{north},{east});out geom;"
    )
    request = Request(
        OVERPASS_ENDPOINT,
        data=urlencode({"data": query}).encode("utf-8"),
        headers={
            "Accept": "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "Ecosystem-Geospatial-Monitor/1.0",
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=35) as response:
            data = _decode_json(response, "overpass-api.de")
    except HTTPError as error:
        raise MonitorError(f"overpass-api.de returned HTTP {error.code}.") from error
    except (URLError, TimeoutError, OSError) as error:
        raise MonitorError("Request to overpass-api.de failed.") from error
    elements = data.get("elements") if isinstance(data, dict) else None
    if not isinstance(elements, list):
        raise MonitorError("OpenStreetMap Overpass returned an invalid response.")
    roads = []
    for element in elements[:20_000]:
        if not isinstance(element, dict) or element.get("type") != "way":
            continue
        tags = element.get("tags")
        points = element.get("geometry")
        if not isinstance(tags, dict) or not isinstance(points, list) or len(points) < 2:
            continue
        coordinates = [
            [point["lon"], point["lat"]]
            for point in points
            if isinstance(point, dict) and _finite_number(point.get("lon")) and _finite_number(point.get("lat"))
            and -180 <= point["lon"] <= 180 and -90 <= point["lat"] <= 90
        ]
        if len(coordinates) >= 2:
            roads.append({"coordinates": coordinates, "highway": str(tags.get("highway", ""))[:32]})
    return roads


def initialize_earth_engine(project_id: str):
    try:
        import ee
        import google.auth
        from google.auth.exceptions import GoogleAuthError
    except ImportError as error:
        raise MonitorError("Install requirements-geospatial.txt before running the Earth Engine analysis.") from error
    try:
        credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/earthengine"])
    except GoogleAuthError as error:
        raise MonitorError("Earth Engine authentication failed; check the configured GitHub OIDC identity.") from error
    try:
        ee.Initialize(credentials, project=project_id)
    except ee.EEException as error:
        raise MonitorError("Earth Engine initialization failed; check project registration and service-account access.") from error
    return ee


def _vectorize(ee, mask, geometry, min_pixels: int, maximum_features: int) -> list[dict[str, Any]]:
    connected = mask.selfMask().connectedPixelCount(maxSize=256, eightConnected=True)
    candidates = mask.updateMask(connected.gte(min_pixels)).selfMask().toByte().rename("label")
    collection = candidates.reduceToVectors(
        reducer=ee.Reducer.countEvery(),
        geometry=geometry,
        scale=10,
        geometryType="polygon",
        eightConnected=True,
        labelProperty="candidate",
        maxPixels=100_000_000,
        tileScale=4,
    ).limit(maximum_features)
    result = collection.getInfo()
    features = result.get("features") if isinstance(result, dict) else None
    if not isinstance(features, list):
        raise MonitorError("Earth Engine returned an invalid candidate feature collection.")
    return features


def _to_candidate(
    feature: dict[str, Any],
    region_id: str,
    candidate_type: str,
    method: str,
    start: str,
    end: str,
    context_url: str,
) -> dict[str, Any] | None:
    geometry = feature.get("geometry")
    if not isinstance(geometry, dict) or geometry.get("type") not in {"Polygon", "MultiPolygon"}:
        return None
    return {
        "type": "Feature",
        "geometry": geometry,
        "properties": {
            "region_id": region_id,
            "candidate_type": candidate_type,
            "method": method,
            "observed_start": start,
            "observed_end": end,
            "review_status": "unverified",
            "nasa_worldview_context": context_url,
        },
    }


def analyze_region(
    ee,
    region: dict[str, Any],
    start: datetime,
    end: datetime,
    roads: list[dict[str, Any]],
    analysis: dict[str, Any],
    context_url: str,
) -> tuple[int, list[dict[str, Any]]]:
    geometry = ee.Geometry.Rectangle(region["bbox"], None, False)
    collection = (
        ee.ImageCollection(EE_COLLECTION)
        .filterBounds(geometry)
        .filterDate(start.strftime("%Y-%m-%d"), (end + timedelta(days=1)).strftime("%Y-%m-%d"))
        .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", region["max_cloud_cover_pct"]))
    )
    scene_count = collection.size().getInfo()
    if not scene_count:
        return 0, []

    def mask_clouds(image):
        scl = image.select("SCL")
        valid = (
            scl.neq(0).And(scl.neq(1)).And(scl.neq(3)).And(scl.neq(7))
            .And(scl.neq(8)).And(scl.neq(9)).And(scl.neq(10)).And(scl.neq(11))
        )
        return image.updateMask(valid).select(["B2", "B3", "B4", "B8", "B11"]).multiply(0.0001)

    image = collection.map(mask_clouds).median().clip(geometry)
    green = image.select("B3")
    nir = image.select("B8")
    ndwi = green.subtract(nir).divide(green.add(nir).max(0.0001))
    water = ndwi.gt(0.1).And(nir.lt(green))

    optical = image.select(["B2", "B3", "B4"])
    kernel = ee.Kernel.circle(radius=3, units="pixels")
    local_mean = optical.reduceNeighborhood(ee.Reducer.mean(), kernel)
    local_std = optical.reduceNeighborhood(ee.Reducer.stdDev(), kernel).max(0.005)
    anomaly = optical.subtract(local_mean).divide(local_std).abs().reduce(ee.Reducer.max())
    water_candidates = water.And(anomaly.gt(analysis["water_anomaly_zscore"]))
    vector_features = _vectorize(
        ee, water_candidates, geometry, analysis["minimum_component_pixels"],
        analysis["maximum_features_per_class"],
    )
    start_text = start.date().isoformat()
    end_text = end.date().isoformat()
    output = [
        candidate for candidate in (
            _to_candidate(
                feature, region["id"], "shallow_water_spectral_anomaly",
                "local Sentinel-2 blue/green/red reflectance outlier inside a shallow-water mask",
                start_text, end_text, context_url,
            )
            for feature in vector_features
        ) if candidate
    ]

    if not roads:
        return int(scene_count), output
    road_features = [
        ee.Feature(ee.Geometry.LineString(road["coordinates"]), {"highway": road["highway"]})
        for road in roads
    ]
    mapped_roads = ee.FeatureCollection(road_features)
    road_mask = ee.Image(0).byte().paint(mapped_roads, 1, 8).rename("mapped")
    ndvi = image.normalizedDifference(["B8", "B4"]).rename("NDVI")
    predictors = image.select(["B2", "B3", "B4", "B8", "B11"]).addBands(ndwi).addBands(ndvi)
    samples = predictors.addBands(road_mask).stratifiedSample(
        numPoints=2400,
        classBand="mapped",
        region=geometry,
        scale=10,
        classValues=[0, 1],
        classPoints=[1200, 1200],
        seed=17,
        dropNulls=True,
        geometries=False,
        tileScale=4,
    )
    histogram = samples.aggregate_histogram("mapped").getInfo() or {}
    if not all(
        any(str(value) == class_id and count > 0 for value, count in histogram.items())
        for class_id in ("0", "1")
    ):
        return int(scene_count), output
    classifier = ee.Classifier.smileRandomForest(numberOfTrees=50, seed=17).train(
        features=samples,
        classProperty="mapped",
        inputProperties=predictors.bandNames(),
    )
    prediction = predictors.classify(classifier).eq(1)
    mapped_buffer = road_mask.focalMax(radius=20, units="meters")
    non_water = water.Not()
    non_vegetated = ndvi.lt(0.75)
    road_candidates = prediction.And(mapped_buffer.Not()).And(non_water).And(non_vegetated)
    road_vectors = _vectorize(
        ee, road_candidates, geometry, analysis["minimum_component_pixels"],
        analysis["maximum_features_per_class"],
    )
    output.extend(
        candidate for candidate in (
            _to_candidate(
                feature, region["id"], "road_like_unmapped_candidate",
                "Sentinel-2 spectral random-forest candidate outside a 20 m OpenStreetMap road buffer",
                start_text, end_text, context_url,
            )
            for feature in road_vectors
        ) if candidate
    )
    return int(scene_count), output


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(data, ensure_ascii=True, indent=2, allow_nan=False) + "\n"
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(encoded)
        temporary.replace(path)
    finally:
        if temporary and temporary.exists():
            temporary.unlink()


def run_monitor(
    config_path: Path = DEFAULT_CONFIG,
    output_dir: Path = ROOT / "dist" / "geospatial-monitor",
    env: dict[str, str] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    config = load_config(config_path)
    run_env = os.environ if env is None else env
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    day = current.astimezone(timezone.utc).date()
    summary: dict[str, Any] = {
        "schema_version": 1,
        "generated_at": current.astimezone(timezone.utc).isoformat(),
        "status": "inactive" if not config["regions"] else "complete",
        "sources": {
            "sentinel_2_catalog": CDSE_STAC_SEARCH,
            "earth_engine_collection": EE_COLLECTION,
            "nasa_worldview_context": NASA_GIBS_WMS,
            "openstreetmap_roads": OVERPASS_ENDPOINT,
            "lancaster_geophysical_mapping": "deferred_until_catalog_endpoint_is_provided",
        },
        "attribution": {
            "copernicus": "Contains modified Copernicus Sentinel data.",
            "nasa": (
                "We acknowledge the use of imagery provided by services from NASA's Global Imagery "
                "Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS)."
            ),
            "openstreetmap": "OpenStreetMap contributors",
        },
        "regions": [],
        "candidate_feature_count": 0,
    }
    features: list[dict[str, Any]] = []
    if config["regions"]:
        project_id = run_env.get("GEE_PROJECT_ID", "")
        if not project_id:
            raise MonitorError("GEE_PROJECT_ID is required when AOIs are configured.")
        ee = initialize_earth_engine(project_id)
        for region in config["regions"]:
            end = datetime.combine(day, datetime.min.time(), timezone.utc)
            start = end - timedelta(days=region["lookback_days"])
            items = search_sentinel_items(region, start, end)
            context_url = worldview_context_url(region, day.isoformat())
            region_summary: dict[str, Any] = {
                "id": region["id"],
                "bbox": region["bbox"],
                "period_start": start.date().isoformat(),
                "period_end": end.date().isoformat(),
                "sentinel_item_count": len(items),
                "sentinel_item_ids": [item["id"] for item in items[:50]],
                "worldview_context_url": context_url,
                "earth_engine_scene_count": 0,
                "candidate_feature_count": 0,
            }
            if not items:
                region_summary["status"] = "no_clear_sentinel_items"
                summary["regions"].append(region_summary)
                continue
            roads = fetch_osm_roads(region)
            scene_count, candidates = analyze_region(
                ee, region, start, end, roads, config["analysis"], context_url,
            )
            region_summary["earth_engine_scene_count"] = scene_count
            region_summary["osm_road_count"] = len(roads)
            region_summary["candidate_feature_count"] = len(candidates)
            region_summary["status"] = "complete" if scene_count else "no_earth_engine_scenes"
            summary["regions"].append(region_summary)
            features.extend(candidates)
        summary["candidate_feature_count"] = len(features)
    _write_json(output_dir / "run-summary.json", summary)
    _write_json(output_dir / "candidates.geojson", {
        "type": "FeatureCollection",
        "features": features,
    })
    return summary


def _check_readiness(config_path: Path) -> int:
    config = load_config(config_path)
    enabled, message = readiness(config, dict(os.environ))
    output = f"enabled={'true' if enabled else 'false'}\n"
    output_path = os.environ.get("GITHUB_OUTPUT")
    if output_path:
        with Path(output_path).open("a", encoding="utf-8") as handle:
            handle.write(output)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with Path(summary_path).open("a", encoding="utf-8") as handle:
            handle.write(f"## Geospatial candidate monitor\n\n{message}\n")
    print(message)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist" / "geospatial-monitor")
    parser.add_argument("--check-readiness", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.check_readiness:
            return _check_readiness(args.config)
        summary = run_monitor(args.config, args.output_dir)
        print(json.dumps(summary, ensure_ascii=True))
        return 0
    except MonitorError as error:
        print(f"Geospatial monitor: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
