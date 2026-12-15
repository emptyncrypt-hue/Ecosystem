import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from scripts.submerged_monitor import (
    CDSE_STAC_SEARCH,
    MonitorError,
    fetch_osm_roads,
    load_config,
    readiness,
    run_monitor,
    search_sentinel_items,
    validate_config,
    worldview_context_url,
)


class SubmergedMonitorTests(unittest.TestCase):
    def test_empty_regions_keep_the_automated_run_inactive_without_network_access(self):
        config = validate_config({"schema_version": 1, "regions": []})
        enabled, message = readiness(config, {
            "GEE_PROJECT_ID": "project",
            "GCP_WIF_PROVIDER": "provider",
            "GEE_SERVICE_ACCOUNT": "reader@example.iam.gserviceaccount.com",
        })
        self.assertFalse(enabled)
        self.assertIn("No AOIs", message)

        with tempfile.TemporaryDirectory() as directory:
            config_path = Path(directory) / "regions.json"
            output_dir = Path(directory) / "output"
            config_path.write_text(json.dumps({"schema_version": 1, "regions": []}), encoding="utf-8")
            summary = run_monitor(
                config_path,
                output_dir,
                env={},
                now=datetime(2026, 12, 15, tzinfo=timezone.utc),
            )
            self.assertEqual(summary["status"], "inactive")
            self.assertEqual(summary["candidate_feature_count"], 0)
            self.assertEqual(
                summary["attribution"]["nasa"],
                "We acknowledge the use of imagery provided by services from NASA's Global Imagery "
                "Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).",
            )
            self.assertEqual(json.loads((output_dir / "candidates.geojson").read_text())["features"], [])

    def test_region_limits_reject_unbounded_or_invalid_scans(self):
        base = {"schema_version": 1, "regions": [{"id": "test", "bbox": [-1, -1, 1, 1]}]}
        with self.assertRaisesRegex(MonitorError, "exceeds the"):
            validate_config(base)
        with self.assertRaisesRegex(MonitorError, "reversed"):
            validate_config({"schema_version": 1, "regions": [{"id": "test", "bbox": [2, 0, 1, 1]}]})

    def test_sentinel_stac_search_uses_the_copernicus_l2a_collection_and_cloud_filter(self):
        calls = []

        def fake_fetch(url, payload):
            calls.append((url, payload))
            return {
                "features": [
                    {"id": "clear-scene", "properties": {"datetime": "2026-12-14T10:00:00Z", "eo:cloud_cover": 12}},
                    {"id": "cloudy-scene", "properties": {"datetime": "2026-12-14T11:00:00Z", "eo:cloud_cover": 75}},
                ]
            }

        region = {
            "id": "coast",
            "bbox": [1.0, 2.0, 1.1, 2.1],
            "lookback_days": 30,
            "max_cloud_cover_pct": 40.0,
        }
        items = search_sentinel_items(
            region,
            datetime(2026, 12, 1, tzinfo=timezone.utc),
            datetime(2026, 12, 15, tzinfo=timezone.utc),
            fake_fetch,
        )
        self.assertEqual(calls[0][0], CDSE_STAC_SEARCH)
        self.assertEqual(calls[0][1]["collections"], ["sentinel-2-l2a"])
        self.assertEqual(calls[0][1]["bbox"], region["bbox"])
        self.assertEqual([item["id"] for item in items], ["clear-scene"])

    def test_worldview_context_url_is_scoped_to_the_configured_region_and_day(self):
        region = {"bbox": [-1.0, 50.0, -0.9, 50.1]}
        url = worldview_context_url(region, "2026-12-15")
        self.assertIn("MODIS_Terra_CorrectedReflectance_TrueColor", url)
        self.assertIn("TIME=2026-12-15", url)
        self.assertIn("BBOX=-1.0%2C50.0%2C-0.9%2C50.1", url)

    def test_osm_road_fetch_is_bounded_to_the_region_and_keeps_valid_ways(self):
        body = json.dumps({
            "elements": [
                {
                    "type": "way",
                    "tags": {"highway": "track"},
                    "geometry": [{"lon": 1.01, "lat": 2.01}, {"lon": 1.02, "lat": 2.02}],
                },
                {"type": "node", "tags": {}, "geometry": []},
            ]
        }).encode("utf-8")

        class FakeResponse:
            headers = {"Content-Length": str(len(body))}

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def read(self, _limit):
                return body

        region = {"bbox": [1.0, 2.0, 1.1, 2.1]}
        with patch("scripts.submerged_monitor.urlopen", return_value=FakeResponse()) as open_url:
            roads = fetch_osm_roads(region)

        request = open_url.call_args.args[0]
        self.assertEqual(request.full_url, "https://overpass-api.de/api/interpreter")
        self.assertEqual(request.method, "POST")
        self.assertEqual(len(roads), 1)
        self.assertEqual(roads[0]["highway"], "track")
        self.assertEqual(roads[0]["coordinates"], [[1.01, 2.01], [1.02, 2.02]])

    def test_config_file_is_validated_and_duplicate_region_ids_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            path.write_text('{"schema_version":1,"regions":[]}', encoding="utf-8")
            self.assertEqual(load_config(path)["regions"], [])
        region = {"id": "duplicate", "bbox": [0, 0, 0.01, 0.01]}
        with self.assertRaisesRegex(MonitorError, "unique"):
            validate_config({"schema_version": 1, "regions": [region, region]})


if __name__ == "__main__":
    unittest.main()
