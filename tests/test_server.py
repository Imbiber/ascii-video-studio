"""End-to-end tests for FastAPI chunked uploads and ASCII job streaming."""

from __future__ import annotations

import base64
from pathlib import Path
import tempfile
import time
import unittest

from fastapi.testclient import TestClient

from generate_demo import generate_demo_video
import server


class TestAsciiServer(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(server.app)

    def test_index_and_health(self) -> None:
        res_root = self.client.get("/")
        self.assertEqual(res_root.status_code, 200)
        self.assertIn("ASCII Video Studio", res_root.text)

        res_health = self.client.get("/api/health")
        self.assertEqual(res_health.status_code, 200)
        body = res_health.json()
        self.assertEqual(body["status"], "ok")
        self.assertGreaterEqual(body["max_upload_mb"], 100)

    def test_rejects_oversized_upload(self) -> None:
        too_big = (server.MAX_UPLOAD_MB + 10) * 1024 * 1024
        res = self.client.post(
            "/api/uploads/init",
            json={"filename": "huge.mp4", "total_size": too_big},
        )
        self.assertEqual(res.status_code, 413)

    def test_chunked_upload_and_frame_pagination(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            mp4_path = Path(tmpdir) / "clip.mp4"
            generate_demo_video(str(mp4_path), width=320, height=180, fps=15, duration_seconds=1.0)
            raw_bytes = mp4_path.read_bytes()

            orig_chunk = server.CHUNK_SIZE_BYTES
            server.CHUNK_SIZE_BYTES = max(1024, len(raw_bytes) // 3)
            try:
                init_res = self.client.post(
                    "/api/uploads/init",
                    json={
                        "filename": "clip.mp4",
                        "total_size": len(raw_bytes),
                        "cols": 50,
                        "include_color": True,
                        "target_fps": 15.0,
                    },
                )
                self.assertEqual(init_res.status_code, 200)
                upload_id = init_res.json()["upload_id"]
                chunk_size = init_res.json()["chunk_size"]

                chunk_idx = 0
                for offset in range(0, len(raw_bytes), chunk_size):
                    piece = raw_bytes[offset : offset + chunk_size]
                    c_res = self.client.post(
                        f"/api/uploads/{upload_id}/chunk?chunk_index={chunk_idx}",
                        content=piece,
                        headers={"Content-Type": "application/octet-stream"},
                    )
                    self.assertEqual(c_res.status_code, 200)
                    chunk_idx += 1

                done_res = self.client.post(f"/api/uploads/{upload_id}/complete")
                self.assertEqual(done_res.status_code, 202)
                job_id = done_res.json()["job_id"]
            finally:
                server.CHUNK_SIZE_BYTES = orig_chunk

            status_data = None
            for _ in range(60):
                st = self.client.get(f"/api/jobs/{job_id}")
                self.assertEqual(st.status_code, 200)
                status_data = st.json()
                if status_data["status"] == "ready":
                    break
                self.assertNotEqual(status_data["status"], "error", status_data.get("error"))
                time.sleep(0.05)

            self.assertIsNotNone(status_data)
            self.assertEqual(status_data["status"], "ready")
            meta = status_data["meta"]
            self.assertEqual(meta["cols"], 50)
            self.assertGreaterEqual(meta["frame_count"], 10)

            frames_res = self.client.get(f"/api/jobs/{job_id}/frames?start=0&limit=5")
            self.assertEqual(frames_res.status_code, 200)
            payload = frames_res.json()
            self.assertEqual(payload["count"], 5)
            self.assertEqual(len(payload["frames"][0]), meta["rows"])
            self.assertEqual(len(payload["frames"][0][0]), 50)

            decoded_rgb = base64.b64decode(payload["colors_b64"][0])
            self.assertEqual(len(decoded_rgb), meta["rows"] * 50 * 3)

            del_res = self.client.delete(f"/api/jobs/{job_id}")
            self.assertEqual(del_res.status_code, 200)


if __name__ == "__main__":
    unittest.main()
