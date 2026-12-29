import contextlib
import errno
import hashlib
import hmac
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Callable, Dict, Optional

try:
    import fcntl  # type: ignore
except ImportError:
    fcntl = None

try:
    import msvcrt  # type: ignore
except ImportError:
    msvcrt = None

logger = logging.getLogger(__name__)

DEFAULT_MEDSAM_DOWNLOAD_URL = (
    "https://zenodo.org/records/10689643/files/medsam_vit_b.pth?download=1"
)
DEFAULT_MEDSAM_SHA256 = (
    "34b34b78c1d18cb8c6bf84cf9c00e135d6d6c965699f3c0e31ef1bc9dcb5be74"
)
DEFAULT_LEGACY_CHECKPOINT = "/legacy-models/medsam_vit_b.pth"
BUNDLED_CHECKPOINT = "/opt/medsam/medsam_vit_b.pth"
DEFAULT_TIMEOUT_SECONDS = 60.0
DEFAULT_RETRIES = 3
DEFAULT_BACKOFF_SECONDS = 2.0
CHUNK_SIZE = 1024 * 1024

_FALSY_FLAGS = {"0", "false", "no", "off"}
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

_process_locks_guard = threading.Lock()
_process_locks: Dict[str, threading.Lock] = {}


class MedSAMWeightError(RuntimeError):
    """Raised when MedSAM weights cannot be verified or downloaded."""


def is_auto_download_enabled() -> bool:
    raw = os.getenv("MEDSAM_AUTO_DOWNLOAD", "true").strip().lower()
    return raw not in _FALSY_FLAGS


def get_download_url() -> str:
    url = os.getenv("MEDSAM_DOWNLOAD_URL", DEFAULT_MEDSAM_DOWNLOAD_URL).strip()
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise MedSAMWeightError(
            f"MEDSAM_DOWNLOAD_URL không hợp lệ (chỉ hỗ trợ http/https): {url!r}"
        )
    return url


def get_expected_sha256() -> str:
    digest = os.getenv("MEDSAM_EXPECTED_SHA256", DEFAULT_MEDSAM_SHA256).strip().lower()
    if not _SHA256_RE.match(digest):
        raise MedSAMWeightError(
            "MEDSAM_EXPECTED_SHA256 không hợp lệ (cần đúng 64 ký tự hex)."
        )
    return digest


def get_legacy_checkpoint() -> str:
    return os.environ.get("MEDSAM_LEGACY_CHECKPOINT", DEFAULT_LEGACY_CHECKPOINT).strip()


def get_download_timeout() -> float:
    raw = os.getenv("MEDSAM_DOWNLOAD_TIMEOUT_SECONDS", str(DEFAULT_TIMEOUT_SECONDS)).strip()
    try:
        return max(1.0, float(raw))
    except ValueError:
        return DEFAULT_TIMEOUT_SECONDS


def get_download_retries() -> int:
    raw = os.getenv("MEDSAM_DOWNLOAD_RETRIES", str(DEFAULT_RETRIES)).strip()
    try:
        return max(1, min(10, int(raw)))
    except ValueError:
        return DEFAULT_RETRIES


def get_download_backoff() -> float:
    raw = os.getenv("MEDSAM_DOWNLOAD_BACKOFF_SECONDS", str(DEFAULT_BACKOFF_SECONDS)).strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        return DEFAULT_BACKOFF_SECONDS


def compute_sha256(file_path: str) -> str:
    hasher = hashlib.sha256()
    with open(file_path, "rb") as fh:
        while True:
            chunk = fh.read(CHUNK_SIZE)
            if not chunk:
                break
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


def _get_thread_lock(target_path: str) -> threading.Lock:
    key = os.path.abspath(target_path)
    with _process_locks_guard:
        lock = _process_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _process_locks[key] = lock
        return lock


def _acquire_file_lock(fh) -> None:
    if fcntl is not None:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        return
    if msvcrt is not None:
        # Ensure at least 1 byte exists for Windows byte-range locking.
        fh.seek(0, os.SEEK_END)
        if fh.tell() == 0:
            fh.write(b"\0")
            fh.flush()
        fh.seek(0)
        while True:
            try:
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError as exc:
                if exc.errno not in (errno.EACCES, errno.EDEADLK, errno.EAGAIN):
                    raise
                time.sleep(0.1)


def _release_file_lock(fh) -> None:
    if fcntl is not None:
        with contextlib.suppress(OSError):
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        return
    if msvcrt is not None:
        with contextlib.suppress(OSError):
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)


@contextlib.contextmanager
def _checkpoint_lock(target_path: str):
    thread_lock = _get_thread_lock(target_path)
    thread_lock.acquire()
    fh = None
    try:
        parent = os.path.dirname(os.path.abspath(target_path))
        os.makedirs(parent, exist_ok=True)
        lock_path = f"{target_path}.lock"
        fh = open(lock_path, "a+b")
        _acquire_file_lock(fh)
        yield
    finally:
        if fh is not None:
            _release_file_lock(fh)
            with contextlib.suppress(OSError):
                fh.close()
        thread_lock.release()


def _make_temp_path(target_path: str) -> str:
    return f"{target_path}.part.{os.getpid()}.{uuid.uuid4().hex}"


def _remove_quietly(path: str) -> None:
    with contextlib.suppress(OSError):
        if os.path.exists(path):
            os.remove(path)


def _copy_legacy_atomic(legacy_path: str, target_path: str, expected_sha256: str) -> None:
    tmp_path = _make_temp_path(target_path)
    hasher = hashlib.sha256()
    try:
        with open(legacy_path, "rb") as src, open(tmp_path, "wb") as dst:
            while True:
                chunk = src.read(CHUNK_SIZE)
                if not chunk:
                    break
                dst.write(chunk)
                hasher.update(chunk)
            dst.flush()
            os.fsync(dst.fileno())

        actual = hasher.hexdigest().lower()
        if not hmac.compare_digest(actual, expected_sha256.lower()):
            raise MedSAMWeightError(
                f"File legacy bị lỗi khi sao chép (SHA-256 thực tế={actual})."
            )
        os.replace(tmp_path, target_path)
    finally:
        _remove_quietly(tmp_path)


def _parse_content_length(header_value: Optional[str]) -> Optional[int]:
    if not header_value:
        return None
    try:
        length = int(header_value.strip())
        return length if length > 0 else None
    except ValueError:
        return None


def _download_to_target(
    url: str,
    target_path: str,
    expected_sha256: str,
    *,
    timeout: float,
    retries: int,
    backoff: float,
) -> None:
    last_error: Optional[Exception] = None
    for attempt in range(1, retries + 1):
        tmp_path = _make_temp_path(target_path)
        logger.info(
            "[MedSAM] Đang tải trọng số từ %s (lần %d/%d)...",
            url,
            attempt,
            retries,
        )
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "LabelWeb-AI-Service/1.1"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as response:
                status = getattr(response, "status", 200)
                if status != 200:
                    raise MedSAMWeightError(f"Nguồn tải trả HTTP {status}.")

                total_bytes = _parse_content_length(response.headers.get("Content-Length"))
                hasher = hashlib.sha256()
                bytes_read = 0
                next_log_pct = 25

                with open(tmp_path, "wb") as dst:
                    while True:
                        chunk = response.read(CHUNK_SIZE)
                        if not chunk:
                            break
                        dst.write(chunk)
                        hasher.update(chunk)
                        bytes_read += len(chunk)
                        if total_bytes:
                            pct = int(bytes_read * 100 / total_bytes)
                            if pct >= next_log_pct and next_log_pct <= 100:
                                logger.info(
                                    "[MedSAM] Tiến độ tải trọng số: %d%% (%.1f/%.1f MB)",
                                    min(pct, 100),
                                    bytes_read / (1024 * 1024),
                                    total_bytes / (1024 * 1024),
                                )
                                next_log_pct = ((pct // 25) + 1) * 25
                    dst.flush()
                    os.fsync(dst.fileno())

            if total_bytes is not None and bytes_read != total_bytes:
                raise MedSAMWeightError(
                    f"Tải thiếu dữ liệu ({bytes_read}/{total_bytes} bytes)."
                )
            if bytes_read <= 0:
                raise MedSAMWeightError("Nguồn tải trả về tệp rỗng.")

            actual = hasher.hexdigest().lower()
            if not hmac.compare_digest(actual, expected_sha256.lower()):
                raise MedSAMWeightError(
                    f"SHA-256 không khớp sau khi tải (thực tế={actual}, mong đợi={expected_sha256.lower()})."
                )

            os.replace(tmp_path, target_path)
            logger.info(
                "[MedSAM] Tải và xác thực SHA-256 trọng số thành công: %s (%.1f MB)",
                target_path,
                bytes_read / (1024 * 1024),
            )
            return
        except (
            urllib.error.HTTPError,
            urllib.error.URLError,
            TimeoutError,
            OSError,
            MedSAMWeightError,
        ) as exc:
            last_error = exc
            logger.warning(
                "[MedSAM] Tải trọng số lần %d/%d thất bại: %s",
                attempt,
                retries,
                exc,
            )
            if attempt < retries and backoff > 0:
                delay = backoff * (2 ** (attempt - 1))
                logger.info("[MedSAM] Chờ %.1fs trước khi thử tải lại...", delay)
                time.sleep(delay)
        finally:
            _remove_quietly(tmp_path)

    raise MedSAMWeightError(
        f"Không thể tải trọng số MedSAM hợp lệ sau {retries} lần thử: {last_error}"
    )


def ensure_medsam_checkpoint(
    target_path: str,
    status_callback: Optional[Callable[[str], None]] = None,
) -> str:
    expected_sha256 = get_expected_sha256()

    # Fast read-only check before creating directories or lock files.
    if is_valid_checkpoint(target_path, expected_sha256):
        logger.info("[MedSAM] Dùng lại trọng số hiện có hợp lệ tại %s", target_path)
        return target_path

    # Keep existing volumes intact. The image copy is outside both Compose mounts.
    if expected_sha256 == DEFAULT_MEDSAM_SHA256 and is_valid_checkpoint(
        BUNDLED_CHECKPOINT, expected_sha256
    ):
        logger.info("[MedSAM] Dùng trọng số có sẵn trong image tại %s", BUNDLED_CHECKPOINT)
        return BUNDLED_CHECKPOINT

    legacy_path = get_legacy_checkpoint()

    try:
        lock_ctx = _checkpoint_lock(target_path)
        lock_ctx.__enter__()
    except OSError as exc:
        if (
            legacy_path
            and os.path.abspath(legacy_path) != os.path.abspath(target_path)
            and is_valid_checkpoint(legacy_path, expected_sha256)
        ):
            logger.info(
                "[MedSAM] Không ghi được %s (%s); dùng trực tiếp file trọng số legacy hợp lệ tại %s",
                target_path,
                exc,
                legacy_path,
            )
            return legacy_path
        raise MedSAMWeightError(
            f"Không thể ghi vào thư mục trọng số MedSAM ({os.path.dirname(os.path.abspath(target_path))}): {exc}"
        ) from exc

    try:
        # Double-check after acquiring cross-process lock to avoid duplicate downloads.
        if is_valid_checkpoint(target_path, expected_sha256):
            logger.info("[MedSAM] Trọng số đã sẵn sàng tại %s sau khi chờ khóa.", target_path)
            return target_path

        if (
            legacy_path
            and os.path.abspath(legacy_path) != os.path.abspath(target_path)
            and is_valid_checkpoint(legacy_path, expected_sha256)
        ):
            try:
                _copy_legacy_atomic(legacy_path, target_path, expected_sha256)
                logger.info(
                    "[MedSAM] Đã sao chép trọng số legacy hợp lệ từ %s sang volume %s",
                    legacy_path,
                    target_path,
                )
                return target_path
            except (OSError, MedSAMWeightError) as exc:
                logger.warning(
                    "[MedSAM] Không thể sao chép trọng số legacy sang %s (%s); dùng trực tiếp %s",
                    target_path,
                    exc,
                    legacy_path,
                )
                return legacy_path

        if os.path.exists(target_path):
            logger.warning(
                "[MedSAM] File trọng số hiện tại ở %s không hợp lệ và sẽ được thay thế bằng bản tải mới.",
                target_path,
            )

        if not is_auto_download_enabled():
            raise MedSAMWeightError(
                f"Không tìm thấy trọng số MedSAM hợp lệ tại {target_path} và MEDSAM_AUTO_DOWNLOAD đang tắt."
            )

        url = get_download_url()
        if status_callback is not None:
            status_callback("downloading")

        _download_to_target(
            url,
            target_path,
            expected_sha256,
            timeout=get_download_timeout(),
            retries=get_download_retries(),
            backoff=get_download_backoff(),
        )
        return target_path
    finally:
        lock_ctx.__exit__(None, None, None)
