import contextlib
import hashlib
import hmac
import logging
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Callable, Optional

logger = logging.getLogger(__name__)

DEFAULT_MEDSAM_DOWNLOAD_URL = (
    "https://zenodo.org/records/10689643/files/medsam_vit_b.pth?download=1"
)
DEFAULT_MEDSAM_SHA256 = (
    "34b34b78c1d18cb8c6bf84cf9c00e135d6d6c965699f3c0e31ef1bc9dcb5be74"
)
BUNDLED_CHECKPOINT = "/opt/medsam/medsam_vit_b.pth"
CHUNK_SIZE = 1024 * 1024

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


class MedSAMWeightError(RuntimeError):
    """Raised when MedSAM weights cannot be verified or downloaded."""


def get_expected_sha256() -> str:
    digest = (os.getenv("MEDSAM_EXPECTED_SHA256") or DEFAULT_MEDSAM_SHA256).strip().lower()
    if not _SHA256_RE.match(digest):
        raise MedSAMWeightError(
            "MEDSAM_EXPECTED_SHA256 không hợp lệ (cần đúng 64 ký tự hex)."
        )
    return digest


def compute_sha256(file_path: str) -> str:
    hasher = hashlib.sha256()
    with open(file_path, "rb") as fh:
        while chunk := fh.read(CHUNK_SIZE):
            hasher.update(chunk)
    return hasher.hexdigest().lower()


def is_valid_checkpoint(file_path: str, expected_sha256: str) -> bool:
    if not file_path or not os.path.isfile(file_path):
        return False
    try:
        if os.path.getsize(file_path) <= 0:
            logger.warning("[MedSAM] File trọng số rỗng: %s", file_path)
            return False
        actual = compute_sha256(file_path)
    except OSError as exc:
        logger.warning("[MedSAM] Không đọc được file trọng số %s: %s", file_path, exc)
        return False

    if hmac.compare_digest(actual, expected_sha256.lower()):
        return True

    logger.warning(
        "[MedSAM] Checksum SHA-256 không khớp tại %s (thực tế=%s, mong đợi=%s).",
        file_path,
        actual,
        expected_sha256.lower(),
    )
    return False


def download_medsam_checkpoint(
    target_path: str,
    *,
    url: str = DEFAULT_MEDSAM_DOWNLOAD_URL,
    expected_sha256: str = DEFAULT_MEDSAM_SHA256,
    timeout: float = 60.0,
    retries: int = 3,
    backoff: float = 2.0,
) -> str:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise MedSAMWeightError(
            f"URL tải trọng số không hợp lệ (chỉ hỗ trợ http/https): {url!r}"
        )
    expected = expected_sha256.strip().lower()
    if not _SHA256_RE.match(expected):
        raise MedSAMWeightError("expected_sha256 không hợp lệ (cần đúng 64 ký tự hex).")

    os.makedirs(os.path.dirname(os.path.abspath(target_path)), exist_ok=True)
    last_error: Optional[Exception] = None

    for attempt in range(1, max(1, retries) + 1):
        tmp_path = f"{target_path}.part.{os.getpid()}.{uuid.uuid4().hex}"
        logger.info("[MedSAM] Đang tải trọng số từ %s (lần %d/%d)...", url, attempt, retries)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "LabelWeb-AI-Service/1.1"})
            with urllib.request.urlopen(req, timeout=timeout) as response:
                status = getattr(response, "status", 200)
                if status != 200:
                    raise MedSAMWeightError(f"Nguồn tải trả HTTP {status}.")
                content_length = response.headers.get("Content-Length")
                try:
                    total_bytes = int(content_length.strip()) if content_length else None
                    if total_bytes is not None and total_bytes <= 0:
                        total_bytes = None
                except ValueError:
                    total_bytes = None

                hasher = hashlib.sha256()
                bytes_read = 0
                with open(tmp_path, "wb") as dst:
                    while chunk := response.read(CHUNK_SIZE):
                        dst.write(chunk)
                        hasher.update(chunk)
                        bytes_read += len(chunk)
                    dst.flush()
                    os.fsync(dst.fileno())

            if total_bytes is not None and bytes_read != total_bytes:
                raise MedSAMWeightError(f"Tải thiếu dữ liệu ({bytes_read}/{total_bytes} bytes).")
            if bytes_read <= 0:
                raise MedSAMWeightError("Nguồn tải trả về tệp rỗng.")

            actual = hasher.hexdigest().lower()
            if not hmac.compare_digest(actual, expected):
                raise MedSAMWeightError(
                    f"SHA-256 không khớp sau khi tải (thực tế={actual}, mong đợi={expected})."
                )

            os.replace(tmp_path, target_path)
            logger.info(
                "[MedSAM] Đã tải và xác thực SHA-256 trọng số: %s (%.1f MB)",
                target_path,
                bytes_read / (1024 * 1024),
            )
            return target_path
        except (
            urllib.error.HTTPError,
            urllib.error.URLError,
            TimeoutError,
            OSError,
            MedSAMWeightError,
        ) as exc:
            last_error = exc
            logger.warning("[MedSAM] Tải trọng số lần %d/%d thất bại: %s", attempt, retries, exc)
            if attempt < retries and backoff > 0:
                time.sleep(backoff * (2 ** (attempt - 1)))
        finally:
            with contextlib.suppress(OSError):
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)

    raise MedSAMWeightError(
        f"Không thể tải trọng số MedSAM hợp lệ sau {retries} lần thử: {last_error}"
    )


def ensure_medsam_checkpoint(
    target_path: str,
    status_callback: Optional[Callable[[str], None]] = None,  # noqa: ARG001
) -> str:
    expected_sha256 = get_expected_sha256()

    if is_valid_checkpoint(target_path, expected_sha256):
        logger.info("[MedSAM] Dùng lại trọng số hiện có hợp lệ tại %s", target_path)
        return target_path

    if expected_sha256 == DEFAULT_MEDSAM_SHA256 and is_valid_checkpoint(
        BUNDLED_CHECKPOINT, expected_sha256
    ):
        logger.info("[MedSAM] Dùng trọng số có sẵn trong image tại %s", BUNDLED_CHECKPOINT)
        return BUNDLED_CHECKPOINT

    raise MedSAMWeightError(
        f"Không tìm thấy trọng số MedSAM hợp lệ tại {target_path} hoặc {BUNDLED_CHECKPOINT}."
    )
