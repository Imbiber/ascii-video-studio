"""FastAPI backend for chunked >100 MB video uploads and ASCII frame streaming."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import os
from pathlib import Path
import shutil
import tempfile
import threading
import time
import uuid
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ascii_engine import DENSE_RAMP, DEFAULT_RAMP, AsciiVideo, load_video_frames
from generate_demo import generate_demo_video

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
UPLOAD_ROOT = Path(os.environ.get("ASCII_UPLOAD_DIR", tempfile.gettempdir())) / "ascii_video_uploads"
UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)

MAX_UPLOAD_MB = int(os.environ.get("MAX_UPLOAD_MB", "500"))
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
CHUNK_SIZE_BYTES = int(os.environ.get("CHUNK_SIZE_BYTES", str(5 * 1024 * 1024)))
MAX_JOB_FRAMES = int(os.environ.get("MAX_JOB_FRAMES", "1800"))
JOB_TTL_SECONDS = int(os.environ.get("JOB_TTL_SECONDS", "1800"))
ALLOWED_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}


@dataclass
class ProcessOptions:
    cols: int = 120
    dense: bool = False
    invert: bool = False
    include_color: bool = True
    target_fps: float = 30.0


@dataclass
class UploadSession:
    upload_id: str
    filename: str
    file_path: Path
    total_size: int
    options: ProcessOptions
    bytes_received: int = 0
    next_chunk_index: int = 0
    completed: bool = False
    created_at: float = field(default_factory=time.time)


@dataclass
class JobState:
    job_id: str
    source_name: str
    status: str = "queued"  # queued | processing | ready | error
    stage: str = "queued"
    progress: float = 0.0
    frames_done: int = 0
    total_est_frames: int = 0
    error: Optional[str] = None
    video: Optional[AsciiVideo] = None
    created_at: float = field(default_factory=time.time)


class InitUploadRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    total_size: int = Field(..., gt=0)
    cols: int = Field(120, ge=40, le=220)
    dense: bool = False
    invert: bool = False
    include_color: bool = True
    target_fps: float = Field(30.0, ge=5.0, le=60.0)


class DemoJobRequest(BaseModel):
    cols: int = Field(120, ge=40, le=220)
    dense: bool = False
    invert: bool = False
    include_color: bool = True
    target_fps: float = Field(30.0, ge=5.0, le=60.0)


_state_lock = threading.Lock()
_uploads: dict[str, UploadSession] = {}
_jobs: dict[str, JobState] = {}
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="ascii-worker")

app = FastAPI(title="ASCII Video Studio API", version="1.0.0")

cors_origins_env = os.environ.get("CORS_ORIGINS", "*").strip()
cors_origins = ["*"] if cors_origins_env == "*" else [o.strip() for o in cors_origins_env.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def _cleanup_expired_state() -> None:
    """Remove expired uploads and finished jobs past JOB_TTL_SECONDS."""
    now = time.time()
    stale_upload_paths: list[Path] = []
    with _state_lock:
        expired_uploads = [
            uid for uid, sess in _uploads.items() if now - sess.created_at > JOB_TTL_SECONDS
        ]
        for uid in expired_uploads:
            sess = _uploads.pop(uid)
            stale_upload_paths.append(sess.file_path)

        expired_jobs = [
            jid
            for jid, job in _jobs.items()
            if job.status in ("ready", "error") and now - job.created_at > JOB_TTL_SECONDS
        ]
        for jid in expired_jobs:
            _jobs.pop(jid)

    for path in stale_upload_paths:
        shutil.rmtree(path.parent, ignore_errors=True)


def _run_job(job_id: str, video_path: Path, options: ProcessOptions, delete_after: bool) -> None:
    """Background worker that processes an uploaded video into ASCII frames."""
    ramp = DENSE_RAMP if options.dense else DEFAULT_RAMP

    def on_progress(done: int, total: int, stage: str) -> None:
        with _state_lock:
            job = _jobs.get(job_id)
            if job is None:
                return
            job.stage = stage
            job.frames_done = done
            job.total_est_frames = total
            if stage == "decoding":
                ratio = (done / total) if total > 0 else 0.0
                job.progress = round(min(0.65, ratio * 0.65), 4)
            elif stage == "normalizing":
                job.progress = 0.70
            elif stage == "mapping":
                ratio = (done / total) if total > 0 else 1.0
                job.progress = round(0.70 + ratio * 0.30, 4)

    with _state_lock:
        job = _jobs.get(job_id)
        if job is None:
            return
        job.status = "processing"
        job.stage = "decoding"

    try:
        video = load_video_frames(
            str(video_path),
            cols=options.cols,
            ramp=ramp,
            invert=options.invert,
            include_color=options.include_color,
            max_frames=MAX_JOB_FRAMES,
            target_fps=options.target_fps,
            progress_callback=on_progress,
            raise_on_error=True,
        )
        with _state_lock:
            job = _jobs.get(job_id)
            if job is not None:
                job.video = video
                job.status = "ready"
                job.stage = "ready"
                job.progress = 1.0
                job.frames_done = len(video.frames)
                job.total_est_frames = len(video.frames)
    except Exception as exc:
        with _state_lock:
            job = _jobs.get(job_id)
            if job is not None:
                job.status = "error"
                job.stage = "error"
                job.error = str(exc)
    finally:
        if delete_after:
            shutil.rmtree(video_path.parent, ignore_errors=True)


def _create_job(source_name: str, video_path: Path, options: ProcessOptions, delete_after: bool) -> JobState:
    job_id = uuid.uuid4().hex
    job = JobState(job_id=job_id, source_name=source_name)
    with _state_lock:
        _jobs[job_id] = job
    _executor.submit(_run_job, job_id, video_path, options, delete_after)
    return job


@app.get("/api/health")
def health() -> dict[str, Any]:
    _cleanup_expired_state()
    return {
        "status": "ok",
        "max_upload_mb": MAX_UPLOAD_MB,
        "chunk_size_bytes": CHUNK_SIZE_BYTES,
        "max_job_frames": MAX_JOB_FRAMES,
    }


@app.post("/api/uploads/init")
def init_upload(payload: InitUploadRequest) -> dict[str, Any]:
    _cleanup_expired_state()
    if payload.total_size > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds maximum allowed size of {MAX_UPLOAD_MB} MB.",
        )

    suffix = Path(payload.filename).suffix.lower() or ".mp4"
    if suffix not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported video format '{suffix}'. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
        )

    upload_id = uuid.uuid4().hex
    session_dir = UPLOAD_ROOT / upload_id
    session_dir.mkdir(parents=True, exist_ok=True)
    file_path = session_dir / f"source{suffix}"

    session = UploadSession(
        upload_id=upload_id,
        filename=Path(payload.filename).name,
        file_path=file_path,
        total_size=payload.total_size,
        options=ProcessOptions(
            cols=payload.cols,
            dense=payload.dense,
            invert=payload.invert,
            include_color=payload.include_color,
            target_fps=payload.target_fps,
        ),
    )
    with _state_lock:
        _uploads[upload_id] = session

    return {
        "upload_id": upload_id,
        "chunk_size": CHUNK_SIZE_BYTES,
        "max_upload_mb": MAX_UPLOAD_MB,
    }


@app.post("/api/uploads/{upload_id}/chunk")
async def upload_chunk(
    upload_id: str,
    request: Request,
    chunk_index: int = Query(..., ge=0),
) -> dict[str, Any]:
    with _state_lock:
        session = _uploads.get(upload_id)
        if session is None:
            raise HTTPException(status_code=404, detail="Upload session not found or expired.")
        if session.completed:
            raise HTTPException(status_code=400, detail="Upload session already completed.")
        if chunk_index != session.next_chunk_index:
            raise HTTPException(
                status_code=409,
                detail=f"Expected chunk_index {session.next_chunk_index}, got {chunk_index}.",
            )
        target_path = session.file_path
        current_bytes = session.bytes_received
        expected_total = session.total_size

    chunk_bytes = 0
    mode = "ab" if chunk_index > 0 else "wb"
    try:
        with open(target_path, mode) as out_file:
            async for piece in request.stream():
                if not piece:
                    continue
                chunk_bytes += len(piece)
                if chunk_bytes > CHUNK_SIZE_BYTES + 65536:
                    raise HTTPException(status_code=413, detail="Single chunk exceeds configured chunk limit.")
                if current_bytes + chunk_bytes > min(MAX_UPLOAD_BYTES, expected_total):
                    raise HTTPException(status_code=413, detail="Uploaded bytes exceed declared file size.")
                out_file.write(piece)
    except HTTPException:
        shutil.rmtree(target_path.parent, ignore_errors=True)
        with _state_lock:
            _uploads.pop(upload_id, None)
        raise

    with _state_lock:
        session = _uploads.get(upload_id)
        if session is None:
            raise HTTPException(status_code=404, detail="Upload session expired.")
        session.bytes_received += chunk_bytes
        session.next_chunk_index += 1
        received = session.bytes_received

    return {
        "upload_id": upload_id,
        "chunk_index": chunk_index,
        "bytes_received": received,
        "total_size": expected_total,
    }


@app.post("/api/uploads/{upload_id}/complete", status_code=202)
def complete_upload(upload_id: str) -> dict[str, Any]:
    with _state_lock:
        session = _uploads.pop(upload_id, None)
        if session is None:
            raise HTTPException(status_code=404, detail="Upload session not found or expired.")
        session.completed = True

    if session.bytes_received != session.total_size:
        shutil.rmtree(session.file_path.parent, ignore_errors=True)
        raise HTTPException(
            status_code=400,
            detail=f"Incomplete upload: received {session.bytes_received} of {session.total_size} bytes.",
        )

    job = _create_job(session.filename, session.file_path, session.options, delete_after=True)
    return {"job_id": job.job_id, "status": job.status}


@app.post("/api/jobs/demo", status_code=202)
def start_demo_job(payload: DemoJobRequest) -> dict[str, Any]:
    _cleanup_expired_state()
    demo_path = BASE_DIR / "demo.mp4"
    if not demo_path.exists():
        generate_demo_video(str(demo_path), duration_seconds=4.0)

    options = ProcessOptions(
        cols=payload.cols,
        dense=payload.dense,
        invert=payload.invert,
        include_color=payload.include_color,
        target_fps=payload.target_fps,
    )
    job = _create_job("demo.mp4", demo_path, options, delete_after=False)
    return {"job_id": job.job_id, "status": job.status}


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str) -> dict[str, Any]:
    with _state_lock:
        job = _jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Job not found.")
        meta = None
        if job.video is not None:
            meta = {
                "cols": job.video.cols,
                "rows": job.video.rows,
                "fps": job.video.fps,
                "frame_count": len(job.video.frames),
                "has_color": job.video.colors is not None,
                "ramp": job.video.ramp,
            }
        return {
            "job_id": job.job_id,
            "source_name": job.source_name,
            "status": job.status,
            "stage": job.stage,
            "progress": job.progress,
            "frames_done": job.frames_done,
            "total_est_frames": job.total_est_frames,
            "error": job.error,
            "meta": meta,
        }


@app.get("/api/jobs/{job_id}/frames")
def get_job_frames(
    job_id: str,
    start: int = Query(0, ge=0),
    limit: int = Query(150, ge=1, le=500),
) -> dict[str, Any]:
    with _state_lock:
        job = _jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Job not found.")
        if job.status != "ready" or job.video is None:
            raise HTTPException(status_code=409, detail=f"Job is not ready (status: {job.status}).")
        video = job.video

    end = min(len(video.frames), start + limit)
    frames_slice = video.frames[start:end]
    colors_b64: Optional[list[str]] = None
    if video.colors is not None:
        colors_b64 = [
            base64.b64encode(video.colors[idx].tobytes()).decode("ascii")
            for idx in range(start, end)
        ]

    return {
        "start": start,
        "count": len(frames_slice),
        "total_frames": len(video.frames),
        "frames": frames_slice,
        "colors_b64": colors_b64,
    }


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str) -> dict[str, str]:
    with _state_lock:
        job = _jobs.pop(job_id, None)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return {"status": "deleted"}


if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")
