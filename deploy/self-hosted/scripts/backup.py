#!/usr/bin/env python3
"""Encrypted logical backups of the self-hosted PostgreSQL database.

The backup contains roles, schema, privileges, authentication data, and
application data. Ciphertext can be copied to another host with scp. The
encryption key stays in a mode-0600 file and in the operator's password
manager; it is not written into the backup. Commands print statuses and
sizes, never passwords, tokens, or row contents.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
INSTALL_ROOT = Path("/usr/local/lib/boulio-backup")
DAILY_KEEP = 7
WEEKLY_KEEP = 4
CIPHER = "aes-256-cbc-pbkdf2-sha256-hmac"
DAILY_ID = re.compile(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}")
WEEKLY_ID = re.compile(r"[0-9]{4}-W[0-9]{2}")
SIGNED_FIELDS = (
    "cipher",
    "created_at",
    "database_bytes",
    "database_sha256",
    "git_commit",
    "globals_bytes",
    "globals_sha256",
    "id",
    "offsite",
    "postgres_image",
    "secrets_bytes",
    "secrets_sha256",
    "toc_entries",
)
CIPHERTEXT_FILES = (
    ("globals.sql.enc", "globals_sha256"),
    ("database.dump.enc", "database_sha256"),
    ("secrets.env.enc", "secrets_sha256"),
)
SNAPSHOT_FILES = tuple(name for name, _field in CIPHERTEXT_FILES) + ("manifest.json",)
FORBIDDEN_OFFSITE_ROOTS = {
    "/",
    "/bin",
    "/etc",
    "/home",
    "/opt",
    "/root",
    "/tmp",
    "/usr",
    "/var",
    "/var/backups",
    "/var/tmp",
}
PRODUCTION_DB_CONTAINER = "boulio-supabase-db"
PRODUCTION_VOLUMES = {
    "boulio-supabase-postgres-data",
    "boulio-supabase-postgres-config",
}
SAFE_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class BackupError(RuntimeError):
    pass


def fail(message: str) -> None:
    raise BackupError(message)


def docker_base() -> list[str]:
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        return ["docker"]
    # A timer has no terminal. Fail immediately instead of waiting for a
    # password. This does not grant passwordless sudo.
    unattended = os.environ.get("BACKUP_UNATTENDED") == "1" or not sys.stdin.isatty()
    if unattended:
        return ["sudo", "-n", "docker"]
    return ["sudo", "docker"]


def run(command: list[str], *, input_bytes: bytes | None = None, check: bool = True) -> subprocess.CompletedProcess[bytes]:
    result = subprocess.run(command, input=input_bytes, capture_output=True, check=False)
    if check and result.returncode != 0:
        detail = redact(result.stderr.decode("utf-8", errors="replace")).strip()
        lines = [line for line in detail.splitlines() if line.strip()]
        error_line = next((line for line in lines if "ERROR:" in line), "")
        tail = error_line or (lines[-1] if lines else "command failed")
        fail(tail)
    return result


def redact(text: str) -> str:
    kept: list[str] = []
    for line in text.splitlines():
        lowered = line.lower()
        if any(token in lowered for token in ("password", "scram-sha", "bearer ", "eyj", "apikey")):
            kept.append("[redacted]")
        else:
            kept.append(line)
    return "\n".join(kept)


def deploy_root() -> Path:
    """Production checkout. The executed program may live outside that checkout."""
    configured = os.environ.get("BOULIO_DEPLOY_ROOT", "").strip()
    path = Path(configured).resolve() if configured else Path(__file__).resolve().parents[1]
    if not (path / "docker-compose.yml").is_file():
        fail("BOULIO_DEPLOY_ROOT must be the deployed self-hosted directory")
    return path


def env_file() -> Path:
    return deploy_root() / ".env"


def load_env(path: Path | None = None) -> dict[str, str]:
    if path is None:
        path = env_file()
    if not path.exists():
        fail(f"Missing {path.name}")
    mode = stat.S_IMODE(path.stat().st_mode)
    if mode & 0o077:
        fail(f"{path.name} permissions are {mode:o}; require 600 or stricter")
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        name, separator, value = line.partition("=")
        if not separator:
            fail("Malformed environment line")
        values[name] = value
    return values


def require_private(path: Path, label: str) -> None:
    mode = stat.S_IMODE(path.stat().st_mode)
    if mode & 0o077:
        fail(f"{label} permissions are {mode:o}; require 600 or stricter")


def read_passphrase(path: Path) -> str:
    if not path.is_file():
        fail("Backup key file is missing")
    require_private(path, "backup key")
    backup_dir = os.environ.get("BACKUP_DIR", "")
    if backup_dir and path.resolve().is_relative_to(Path(backup_dir).resolve()):
        fail("Backup key must not live inside the backup directory")
    passphrase = path.read_text(encoding="utf-8").splitlines()
    if not passphrase or len(passphrase[0]) < 32:
        fail("Backup key must be at least 32 characters")
    return passphrase[0]


def hmac_key(passphrase: str) -> bytes:
    return hashlib.sha256(f"boulio-backup-hmac-v1\n{passphrase}".encode()).digest()


def encrypt_bytes(plaintext: bytes, passphrase: str) -> bytes:
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", delete=False) as handle:
        handle.write(passphrase + "\n")
        key_path = handle.name
    os.chmod(key_path, 0o600)
    try:
        result = run(
            [
                "openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-md", "sha256",
                "-iter", "600000", "-salt", "-pass", f"file:{key_path}",
            ],
            input_bytes=plaintext,
        )
        return result.stdout
    finally:
        os.remove(key_path)


def decrypt_bytes(ciphertext: bytes, passphrase: str) -> bytes:
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", delete=False) as handle:
        handle.write(passphrase + "\n")
        key_path = handle.name
    os.chmod(key_path, 0o600)
    try:
        result = run(
            [
                "openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-md", "sha256",
                "-iter", "600000", "-salt", "-pass", f"file:{key_path}",
            ],
            input_bytes=ciphertext,
            check=False,
        )
        if result.returncode != 0:
            fail("Backup ciphertext did not decrypt")
        return result.stdout
    finally:
        os.remove(key_path)


def signed_payload(manifest: dict[str, object]) -> bytes:
    missing = [field for field in SIGNED_FIELDS if field not in manifest]
    if missing:
        fail("Backup manifest is missing " + ", ".join(missing))
    if manifest["offsite"] not in {"copied", "not_configured"}:
        fail("Backup manifest has an unknown off-site status")
    payload = {field: manifest[field] for field in SIGNED_FIELDS}
    return json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()


def sign_manifest(manifest: dict[str, object], passphrase: str) -> dict[str, object]:
    signed = dict(manifest)
    signed["hmac_sha256"] = hmac.new(hmac_key(passphrase), signed_payload(signed), hashlib.sha256).hexdigest()
    return signed


def verify_manifest(manifest: dict[str, object], passphrase: str) -> None:
    expected = manifest.get("hmac_sha256")
    if not isinstance(expected, str):
        fail("Backup manifest has no integrity signature")
    actual = hmac.new(hmac_key(passphrase), signed_payload(manifest), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(actual, expected):
        fail("Backup manifest integrity check failed")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_private(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(path.parent, 0o700)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(data)
    os.chmod(path, 0o600)


def backup_dir() -> Path:
    configured = os.environ.get("BACKUP_DIR", "").strip()
    path = Path(configured) if configured else Path("/var/backups/boulio")
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def key_file() -> Path:
    configured = os.environ.get("BACKUP_KEY_FILE", "").strip()
    if not configured:
        fail("Set BACKUP_KEY_FILE to a mode-0600 key that is not inside the backup directory")
    return Path(configured)


def source_container() -> str:
    return os.environ.get("BACKUP_SOURCE_CONTAINER", PRODUCTION_DB_CONTAINER).strip() or PRODUCTION_DB_CONTAINER


def git_commit() -> str:
    result = subprocess.run(
        ["git", "-C", str(deploy_root()), "rev-parse", "HEAD"],
        capture_output=True, text=True, check=False,
    )
    if result.returncode != 0:
        return "unknown"
    return result.stdout.strip()


def postgres_image() -> str:
    for line in (deploy_root() / "docker-compose.yml").read_text(encoding="utf-8").splitlines():
        if "supabase/postgres:" in line and "@sha256:" in line:
            return line.split("image:", 1)[-1].strip()
    fail("Pinned PostgreSQL image was not found")
    return ""


def admin_shell(argv: list[str]) -> str:
    """Run a database client as supabase_admin without putting the password on argv.

    The postgres operating-system user is not a superuser in this image. Reserved
    roles such as anon can only be restored by supabase_admin. The password is
    already in the container environment and is not printed.
    """
    quoted = " ".join(shlex.quote(part) for part in argv)
    return 'export PGPASSWORD="$POSTGRES_PASSWORD"\nexec ' + quoted


def psql(container: str, sql: str) -> str:
    result = run(
        docker_base() + [
            "exec", "-i", "-u", "postgres", container,
            "psql", "--username=postgres", "--dbname=postgres", "--no-password",
            "--set=ON_ERROR_STOP=1", "--tuples-only", "--no-align",
        ],
        input_bytes=sql.encode(),
    )
    return result.stdout.decode().strip()


def dump_database(container: str) -> bytes:
    result = run(
        docker_base() + [
            "exec", "-i", "-u", "postgres", container, "sh", "-c",
            admin_shell([
                "pg_dump", "--format=custom", "--no-password",
                "--username=supabase_admin", "--dbname=postgres",
            ]),
        ]
    )
    if not result.stdout.startswith(b"PGDMP"):
        fail("Database dump is not a PostgreSQL custom archive")
    return result.stdout


def dump_globals(container: str) -> bytes:
    result = run(
        docker_base() + [
            "exec", "-i", "-u", "postgres", container, "sh", "-c",
            admin_shell([
                "pg_dumpall", "--globals-only", "--no-password", "--username=supabase_admin",
            ]),
        ]
    )
    text = result.stdout.decode("utf-8", errors="replace")
    if "CREATE ROLE" not in text or "ALTER ROLE" not in text:
        fail("Role dump did not include role definitions")
    return result.stdout


def stage_dump(container: str, dump: bytes, remote: str) -> None:
    with tempfile.NamedTemporaryFile(delete=False) as handle:
        handle.write(dump)
        local = handle.name
    os.chmod(local, 0o600)
    try:
        run(docker_base() + ["cp", local, f"{container}:{remote}"])
        run(docker_base() + ["exec", "-u", "root", container, "chown", "postgres:postgres", remote])
        run(docker_base() + ["exec", "-u", "root", container, "chmod", "600", remote])
    finally:
        os.remove(local)


def schema_in_toc(text: str, name: str) -> bool:
    """True when the archive lists a schema object or its privilege entry.

    PostgreSQL 17 omits CREATE SCHEMA public from a dump of an existing
    database and records that schema as an ACL entry instead.
    """
    schema_entry = re.compile(rf"(?:^|\s)SCHEMA - {re.escape(name)}(?:\s|$)")
    schema_acl = re.compile(rf"(?:^|\s)ACL - SCHEMA {re.escape(name)}(?:\s|$)")
    for line in text.splitlines():
        if not line or line.startswith(";"):
            continue
        if schema_entry.search(line) or schema_acl.search(line):
            return True
    return False


def toc_summary(container: str, dump: bytes) -> int:
    remote = f"/tmp/boulio-backup-{secrets.token_hex(6)}.dump"
    try:
        stage_dump(container, dump, remote)
        listed = run(
            docker_base() + [
                "exec", "-u", "postgres", container,
                "pg_restore", "--list", remote,
            ]
        )
        text = listed.stdout.decode("utf-8", errors="replace")
        entries = [line for line in text.splitlines() if line and not line.startswith(";")]
        missing: list[str] = []
        for name in ("auth", "public", "boulio_deploy"):
            if not schema_in_toc(text, name):
                missing.append(f"schema {name}")
            elif f"TABLE DATA {name} " not in text:
                missing.append(f"table data {name}")
        if missing:
            fail("Database dump is missing " + ", ".join(missing))
        return len(entries)
    finally:
        subprocess.run(docker_base() + ["exec", "-u", "root", container, "rm", "-f", remote], check=False)


def normalize_offsite_root(path: str) -> str:
    raw = path.strip()
    if not raw.startswith("/") or raw.endswith("/"):
        raw = raw.rstrip("/")
    if not raw.startswith("/"):
        fail("Off-site backup path must be a dedicated absolute directory")
    parts = raw.split("/")
    if any(part in {"", ".", ".."} for part in parts[1:]):
        fail("Refusing an unsafe off-site path")
    if raw in FORBIDDEN_OFFSITE_ROOTS or "boulio-backups" not in parts:
        fail("Off-site backup path must be a dedicated boulio-backups directory")
    return raw


def parse_offsite() -> tuple[str, object] | None:
    raw = os.environ.get("BACKUP_OFFSITE_DEST", "").strip()
    if not raw:
        return None
    if raw.startswith("/"):
        return ("local", Path(normalize_offsite_root(str(Path(raw).resolve()))))
    if "@" not in raw or ":" not in raw.split("@", 1)[-1]:
        fail("BACKUP_OFFSITE_DEST must be an absolute directory or user@host:/path")
    user_host, remote_path = raw.rsplit(":", 1)
    if not re.fullmatch(r"[A-Za-z0-9_.:@-]+", user_host) or user_host.startswith("-") or "@" not in user_host:
        fail("Refusing an unsafe off-site host")
    return ("remote", (user_host, normalize_offsite_root(remote_path)))


def snapshot_identity(kind: str, name: str) -> None:
    if kind == "daily" and DAILY_ID.fullmatch(name):
        return
    if kind == "weekly" and WEEKLY_ID.fullmatch(name):
        return
    fail("Refusing an unsafe backup id")


def local_offsite_dir(root: Path, kind: str, name: str) -> Path:
    snapshot_identity(kind, name)
    base = Path(normalize_offsite_root(str(root.resolve())))
    child = (base / kind / name).resolve()
    if child.parent.parent != base:
        fail("Refusing to use a backup path outside the dedicated directory")
    return child


def remote_offsite_dir(root: str, kind: str, name: str) -> str:
    base = normalize_offsite_root(root)
    snapshot_identity(kind, name)
    child = f"{base}/{kind}/{name}"
    if not child.startswith(base + "/"):
        fail("Refusing to use a backup path outside the dedicated directory")
    return child


def ssh_options() -> list[str]:
    options = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes"]
    identity = os.environ.get("BACKUP_SSH_IDENTITY", "").strip()
    known_hosts = os.environ.get("BACKUP_SSH_KNOWN_HOSTS", "").strip()
    if not identity and not known_hosts:
        return options
    if not identity or not known_hosts:
        fail("Set both BACKUP_SSH_IDENTITY and BACKUP_SSH_KNOWN_HOSTS")
    for label, path in (("SSH identity", identity), ("SSH known hosts", known_hosts)):
        parts = path.split("/")
        if not path.startswith("/") or path.endswith("/") or any(part in {"", ".", ".."} for part in parts[1:]):
            fail(f"Refusing an unsafe {label} path")
    return options + [
        "-o", "IdentitiesOnly=yes",
        "-o", f"UserKnownHostsFile={known_hosts}",
        "-i", identity,
    ]


def ssh_command(user_host: str, remote_command: str) -> list[str]:
    return ["ssh", *ssh_options(), user_host, remote_command]


def ensure_local_dir(path: Path) -> None:
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)
    if path.parent.exists():
        os.chmod(path.parent, 0o700)


def copy_local_files(source: Path, target: Path, names: tuple[str, ...]) -> None:
    ensure_local_dir(target)
    for name in names:
        if name not in SNAPSHOT_FILES:
            fail("Refusing to copy an unexpected backup file")
        destination = target / name
        shutil.copy2(source / name, destination)
        os.chmod(destination, 0o600)


def ensure_remote_dir(user_host: str, path: str) -> None:
    run(ssh_command(user_host, f"mkdir -p -m 700 -- {shell_quote(path)}"))


def copy_remote_files(user_host: str, root: str, source: Path, kind: str, name: str, names: tuple[str, ...]) -> None:
    directory = remote_offsite_dir(root, kind, name)
    ensure_remote_dir(user_host, normalize_offsite_root(root))
    ensure_remote_dir(user_host, f"{normalize_offsite_root(root)}/{kind}")
    ensure_remote_dir(user_host, directory)
    for filename in names:
        if filename not in SNAPSHOT_FILES:
            fail("Refusing to copy an unexpected backup file")
        remote_file = f"{directory}/{filename}"
        run(["scp", "-p", *ssh_options(), str(source / filename), f"{user_host}:{remote_file}"])
        run(ssh_command(user_host, f"chmod 600 -- {shell_quote(remote_file)}"))


def copy_snapshot_files(source: Path, kind: str, name: str, names: tuple[str, ...]) -> None:
    destination = parse_offsite()
    if destination is None:
        fail("Off-site destination is not configured")
    if destination[0] == "local":
        copy_local_files(source, local_offsite_dir(destination[1], kind, name), names)
        return
    user_host, root = destination[1]
    copy_remote_files(user_host, root, source, kind, name, names)


def remote_text(user_host: str, remote_command: str) -> bytes:
    result = run(ssh_command(user_host, remote_command), check=False)
    if result.returncode != 0:
        detail = redact(result.stderr.decode("utf-8", errors="replace")).lower()
        if "no such file" in detail or "not found" in detail:
            fail("Off-site backup file is missing")
        tail = redact(result.stderr.decode("utf-8", errors="replace")).strip().splitlines()
        fail(tail[-1] if tail else "Off-site backup could not be read")
    return result.stdout


def file_sha256(destination: tuple[str, object], kind: str, name: str, filename: str) -> str:
    if filename not in SNAPSHOT_FILES:
        fail("Refusing to read an unexpected backup file")
    if destination[0] == "local":
        path = local_offsite_dir(destination[1], kind, name) / filename
        if not path.is_file():
            fail("Off-site backup file is missing")
        return sha256(path.read_bytes())
    user_host, root = destination[1]
    remote_file = f"{remote_offsite_dir(root, kind, name)}/{filename}"
    output = remote_text(user_host, f"sha256sum -- {shell_quote(remote_file)}").decode()
    token = output.split()
    if not token or not re.fullmatch(r"[0-9a-f]{64}", token[0]):
        fail("Off-site checksum was not readable")
    return token[0]


def read_offsite_manifest(destination: tuple[str, object], kind: str, name: str) -> bytes:
    if destination[0] == "local":
        path = local_offsite_dir(destination[1], kind, name) / "manifest.json"
        if not path.is_file():
            fail("Off-site backup file is missing")
        return path.read_bytes()
    user_host, root = destination[1]
    remote_file = f"{remote_offsite_dir(root, kind, name)}/manifest.json"
    return remote_text(user_host, f"cat -- {shell_quote(remote_file)}")


def verify_offsite_files(source: Path, kind: str, name: str, passphrase: str) -> None:
    destination = parse_offsite()
    if destination is None:
        fail("Off-site destination is not configured")
    copied = read_offsite_manifest(destination, kind, name)
    local = (source / "manifest.json").read_bytes()
    if copied != local:
        fail("Copied manifest does not match the local manifest")
    manifest = json.loads(copied.decode("utf-8"))
    verify_manifest(manifest, passphrase)
    if manifest.get("offsite") != "copied":
        fail("Off-site manifest does not record a verified copy")
    for filename, field in CIPHERTEXT_FILES:
        if file_sha256(destination, kind, name, filename) != manifest[field]:
            fail("Off-site ciphertext does not match its manifest")
        if sha256((source / filename).read_bytes()) != manifest[field]:
            fail("Local ciphertext does not match the copied manifest")


def list_offsite_ids(kind: str) -> list[str]:
    destination = parse_offsite()
    if destination is None:
        return []
    pattern = DAILY_ID if kind == "daily" else WEEKLY_ID
    if destination[0] == "local":
        directory = Path(normalize_offsite_root(str(destination[1].resolve()))) / kind
        if not directory.is_dir():
            return []
        return sorted(path.name for path in directory.iterdir() if path.is_dir() and pattern.fullmatch(path.name))
    user_host, root = destination[1]
    directory = f"{normalize_offsite_root(root)}/{kind}"
    output = remote_text(user_host, f"if [ -d {shell_quote(directory)} ]; then ls -1 -- {shell_quote(directory)}; fi")
    return sorted(line.strip() for line in output.decode().splitlines() if pattern.fullmatch(line.strip()))


def prune_offsite() -> None:
    destination = parse_offsite()
    if destination is None:
        return
    for kind, limit in (("daily", DAILY_KEEP), ("weekly", WEEKLY_KEEP)):
        names = list_offsite_ids(kind)
        keep = select_keep(names, limit)
        for name in names:
            if name in keep:
                continue
            if destination[0] == "local":
                shutil.rmtree(local_offsite_dir(destination[1], kind, name))
                continue
            user_host, root = destination[1]
            child = remote_offsite_dir(root, kind, name)
            run(ssh_command(user_host, f"rm -rf -- {shell_quote(child)}"))


def shell_quote(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_./@:-]+", value):
        fail("Refusing an unsafe remote path")
    return "'" + value.replace("'", "'\\''") + "'"


def iso_week(stamp: str) -> str:
    moment = datetime.strptime(stamp[:13], "%Y%m%dT%H%M").replace(tzinfo=timezone.utc)
    year, week, _ = moment.isocalendar()
    return f"{year}-W{week:02d}"


def select_keep(names: list[str], limit: int) -> set[str]:
    ordered = sorted(names)
    if len(ordered) <= limit:
        return set(ordered)
    return set(ordered[-limit:])


def prune(root: Path) -> None:
    rules = (("daily", DAILY_ID, DAILY_KEEP), ("weekly", WEEKLY_ID, WEEKLY_KEEP))
    for kind, pattern, limit in rules:
        collection = root / kind
        if not collection.is_dir():
            continue
        names = [
            path.name for path in collection.iterdir()
            if path.is_dir() and not path.is_symlink() and pattern.fullmatch(path.name)
        ]
        keep = select_keep(names, limit)
        for name in names:
            if name in keep:
                continue
            child = collection / name
            if child.is_symlink() or child.resolve().parent != collection.resolve():
                continue
            shutil.rmtree(child)


def manifest_document(manifest: dict[str, object]) -> bytes:
    return (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()


def write_ciphertext(directory: Path, files: dict[str, bytes]) -> None:
    directory.mkdir(parents=True, mode=0o700)
    os.chmod(directory.parent, 0o700)
    os.chmod(directory, 0o700)
    allowed = {name for name, _field in CIPHERTEXT_FILES}
    for name, data in files.items():
        if name not in allowed:
            fail("Refusing to store an unexpected backup file")
        write_private(directory / name, data)


def publish_weekly(daily: Path, weekly: Path) -> bool:
    """Save the first snapshot of an ISO week. Later daily backups leave it unchanged."""
    if weekly.exists():
        return False
    weekly.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(weekly.parent, 0o700)
    weekly.mkdir(mode=0o700)
    os.chmod(weekly, 0o700)
    for path in daily.iterdir():
        if not path.is_file() or path.name not in SNAPSHOT_FILES:
            continue
        target = weekly / path.name
        if path.name == "manifest.json":
            shutil.copy2(path, target)
        else:
            try:
                os.link(path, target)
            except OSError:
                shutil.copy2(path, target)
        os.chmod(target, 0o600)
    return True


def publish_verified_copy(daily: Path, weekly: Path | None, created_weekly: bool, passphrase: str) -> None:
    verify_offsite_files(daily, "daily", daily.name, passphrase)
    if created_weekly and weekly is not None:
        verify_offsite_files(weekly, "weekly", weekly.name, passphrase)
    prune_offsite()


def finalize_snapshot(daily: Path, manifest: dict[str, object], passphrase: str) -> str:
    if not DAILY_ID.fullmatch(daily.name):
        fail("Refusing an unsafe backup id")
    destination = parse_offsite()
    ciphertext_names = tuple(name for name, _field in CIPHERTEXT_FILES)
    if destination is not None:
        copy_snapshot_files(daily, "daily", daily.name, ciphertext_names)
        for filename, field in CIPHERTEXT_FILES:
            if file_sha256(destination, "daily", daily.name, filename) != manifest[field]:
                fail("Off-site ciphertext does not match the new backup")
        offsite = "copied"
    else:
        offsite = "not_configured"
    signed = dict(manifest)
    signed["offsite"] = offsite
    signed = sign_manifest(signed, passphrase)
    write_private(daily / "manifest.json", manifest_document(signed))
    weekly = daily.parent.parent / "weekly" / iso_week(daily.name)
    created_weekly = publish_weekly(daily, weekly)
    if destination is not None:
        copy_snapshot_files(daily, "daily", daily.name, ("manifest.json",))
        if created_weekly:
            copy_snapshot_files(weekly, "weekly", weekly.name, SNAPSHOT_FILES)
        publish_verified_copy(daily, weekly if created_weekly else None, created_weekly, passphrase)
    return offsite


def container_mounts(container: str) -> set[str]:
    result = run(docker_base() + ["inspect", "--format", "{{json .Mounts}}", container])
    mounts = json.loads(result.stdout.decode() or "[]")
    names: set[str] = set()
    for mount in mounts:
        if isinstance(mount, dict) and mount.get("Name"):
            names.add(str(mount["Name"]))
    return names


def assert_restore_target(container: str) -> None:
    # Compose always names the database container boulio-supabase-db. Recovery
    # uses that name on new volumes. The volume names, not the container name,
    # distinguish production data from a restore target.
    mounts = container_mounts(container)
    overlap = mounts & PRODUCTION_VOLUMES
    if overlap:
        fail("Refusing to restore into a production data volume")
    published = run(docker_base() + ["inspect", "--format", "{{json .HostConfig.PortBindings}}", container])
    bindings = published.stdout.decode().strip()
    if bindings not in {"", "null", "{}"}:
        fail("Refusing to restore into a container that publishes a host port")


def command_backup() -> None:
    started = time.monotonic()
    passphrase = read_passphrase(key_file())
    env_bytes = env_file().read_bytes()
    container = source_container()
    globals_plain = dump_globals(container)
    database_plain = dump_database(container)
    toc_entries = toc_summary(container, database_plain)
    files = {
        "globals.sql.enc": encrypt_bytes(globals_plain, passphrase),
        "database.dump.enc": encrypt_bytes(database_plain, passphrase),
        "secrets.env.enc": encrypt_bytes(env_bytes, passphrase),
    }
    created = datetime.now(timezone.utc).replace(microsecond=0)
    stamp = created.strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(3)
    root = backup_dir()
    snapshot = root / "daily" / stamp
    manifest: dict[str, object] = {
        "cipher": CIPHER,
        "created_at": created.isoformat().replace("+00:00", "Z"),
        "database_bytes": len(files["database.dump.enc"]),
        "database_plaintext_bytes": len(database_plain),
        "database_sha256": sha256(files["database.dump.enc"]),
        "git_commit": git_commit(),
        "globals_bytes": len(files["globals.sql.enc"]),
        "globals_plaintext_bytes": len(globals_plain),
        "globals_sha256": sha256(files["globals.sql.enc"]),
        "id": stamp,
        "postgres_image": postgres_image(),
        "secrets_bytes": len(files["secrets.env.enc"]),
        "secrets_sha256": sha256(files["secrets.env.enc"]),
        "toc_entries": toc_entries,
    }
    write_ciphertext(snapshot, files)
    offsite = finalize_snapshot(snapshot, manifest, passphrase)
    prune(root)
    latest = {
        "id": stamp,
        "created_at": manifest["created_at"],
        "offsite": offsite,
        "path": f"daily/{stamp}",
    }
    write_private(root / "latest.json", (json.dumps(latest, indent=2) + "\n").encode())
    elapsed = time.monotonic() - started
    ciphertext = sum(len(value) for value in files.values())
    print(json.dumps({
        "ok": True,
        "id": stamp,
        "backup_seconds": round(elapsed, 3),
        "ciphertext_bytes": ciphertext,
        "database_plaintext_bytes": len(database_plain),
        "globals_plaintext_bytes": len(globals_plain),
        "secrets_bytes": len(env_bytes),
        "toc_entries": toc_entries,
        "offsite": offsite,
    }, sort_keys=True))


def locate_snapshot(root: Path, backup_id: str) -> Path:
    if DAILY_ID.fullmatch(backup_id):
        daily = root / "daily" / backup_id
        if daily.is_dir() and (daily / "manifest.json").is_file():
            return daily
        weekly_root = root / "weekly"
        if weekly_root.is_dir():
            for path in sorted(weekly_root.iterdir()):
                if not path.is_dir() or path.is_symlink() or not WEEKLY_ID.fullmatch(path.name):
                    continue
                manifest_path = path / "manifest.json"
                if not manifest_path.is_file():
                    continue
                try:
                    saved = json.loads(manifest_path.read_text(encoding="utf-8"))
                except json.JSONDecodeError:
                    continue
                if saved.get("id") == backup_id:
                    return path
        fail("Backup id was not found")
    if WEEKLY_ID.fullmatch(backup_id):
        candidate = root / "weekly" / backup_id
        if candidate.is_dir():
            return candidate
        fail("Backup id was not found")
    fail("Unsafe backup id")
    return root


def load_snapshot(backup_id: str | None) -> tuple[Path, dict[str, object], str]:
    passphrase = read_passphrase(key_file())
    root = backup_dir()
    if backup_id is None:
        latest_path = root / "latest.json"
        if not latest_path.exists():
            fail("No backup has been recorded")
        latest = json.loads(latest_path.read_text(encoding="utf-8"))
        backup_id = str(latest["id"])
    snapshot = locate_snapshot(root, backup_id)
    manifest = json.loads((snapshot / "manifest.json").read_text(encoding="utf-8"))
    verify_manifest(manifest, passphrase)
    for name, field in (
        ("globals.sql.enc", "globals_sha256"),
        ("database.dump.enc", "database_sha256"),
        ("secrets.env.enc", "secrets_sha256"),
    ):
        if sha256((snapshot / name).read_bytes()) != manifest[field]:
            fail(f"{name} does not match its manifest")
    return snapshot, manifest, passphrase


def command_check() -> None:
    require_offsite = "--require-offsite" in sys.argv
    deep = "--deep" in sys.argv
    max_age = 26.0
    if "--max-age-hours" in sys.argv:
        index = sys.argv.index("--max-age-hours")
        max_age = float(sys.argv[index + 1])
    backup_id = None
    if "--backup-id" in sys.argv:
        backup_id = sys.argv[sys.argv.index("--backup-id") + 1]
    snapshot, manifest, passphrase = load_snapshot(backup_id)
    created = datetime.fromisoformat(str(manifest["created_at"]).replace("Z", "+00:00"))
    age_hours = (datetime.now(timezone.utc) - created).total_seconds() / 3600
    if age_hours > max_age:
        fail(f"Newest checked backup is {age_hours:.1f} hours old")
    destination = parse_offsite()
    if require_offsite and destination is None:
        fail("BACKUP_OFFSITE_DEST is required to verify the off-site copy")
    if manifest.get("offsite") != "copied" and (require_offsite or destination is not None):
        fail("Backup has not been copied off the server")
    if manifest.get("offsite") == "copied":
        if destination is None:
            fail("BACKUP_OFFSITE_DEST is required to verify the off-site copy")
        verify_offsite_files(snapshot, snapshot.parent.name, snapshot.name, passphrase)
    if deep:
        database = decrypt_bytes((snapshot / "database.dump.enc").read_bytes(), passphrase)
        entries = toc_summary(source_container(), database)
        if entries != manifest.get("toc_entries"):
            fail("Deep check could not list the expected database archive")
        globals_text = decrypt_bytes((snapshot / "globals.sql.enc").read_bytes(), passphrase).decode("utf-8", errors="replace")
        if "CREATE ROLE" not in globals_text:
            fail("Deep check could not read the role archive")
    print(json.dumps({
        "ok": True,
        "id": manifest["id"],
        "age_hours": round(age_hours, 3),
        "offsite": manifest.get("offsite", "unknown"),
        "deep": deep,
    }, sort_keys=True))


def clear_image_default_privileges(container: str) -> None:
    """Drop image default grants before pg_restore creates tables.

    The pinned image grants anon, authenticated, and service_role privileges on
    tables as they are created. pg_restore does not revoke those grants when
    the dumped table revoked one of them later. Clearing default privileges
    first lets the archive's GRANT statements recreate the source privileges.
    The archive restores default privileges after the tables exist.
    """
    sql = r"""
do $reset$
declare
  entry record;
  object_kind text;
  statement text;
begin
  for entry in
    select distinct pg_get_userbyid(d.defaclrole) as role_name,
           n.nspname as schema_name,
           d.defaclobjtype::text as object_type,
           coalesce(grantee.rolname, 'PUBLIC') as grantee_name
    from pg_default_acl d
    left join pg_namespace n on n.oid = d.defaclnamespace
    cross join lateral aclexplode(d.defaclacl) as exploded
    left join pg_roles grantee on grantee.oid = exploded.grantee
  loop
    object_kind := case entry.object_type
      when 'r' then 'TABLES'
      when 'S' then 'SEQUENCES'
      when 'f' then 'FUNCTIONS'
      when 'T' then 'TYPES'
      when 'n' then 'SCHEMAS'
      else null
    end;
    if object_kind is null or entry.schema_name is null or entry.role_name is null then
      continue;
    end if;
    if entry.grantee_name = 'PUBLIC' then
      statement := format(
        'alter default privileges for role %I in schema %I revoke all on %s from PUBLIC',
        entry.role_name, entry.schema_name, object_kind
      );
    else
      statement := format(
        'alter default privileges for role %I in schema %I revoke all on %s from %I',
        entry.role_name, entry.schema_name, object_kind, entry.grantee_name
      );
    end if;
    execute statement;
  end loop;
end
$reset$;
"""
    run(
        docker_base() + [
            "exec", "-i", "-u", "postgres", container, "sh", "-c",
            admin_shell([
                "psql", "--username=supabase_admin", "--dbname=postgres", "--no-password",
                "--set=ON_ERROR_STOP=1",
            ]),
        ],
        input_bytes=sql.encode(),
    )


def command_restore() -> None:
    if "--confirm-isolated" not in sys.argv:
        fail("Restore requires --confirm-isolated")
    if "--target-container" not in sys.argv:
        fail("Restore requires --target-container")
    container = sys.argv[sys.argv.index("--target-container") + 1]
    if not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{0,62}", container):
        fail("Unsafe target container name")
    assert_restore_target(container)
    backup_id = None
    if "--backup-id" in sys.argv:
        backup_id = sys.argv[sys.argv.index("--backup-id") + 1]
    started = time.monotonic()
    snapshot, manifest, passphrase = load_snapshot(backup_id)
    globals_sql = decrypt_bytes((snapshot / "globals.sql.enc").read_bytes(), passphrase)
    database = decrypt_bytes((snapshot / "database.dump.enc").read_bytes(), passphrase)
    globals_result = run(
        docker_base() + [
            "exec", "-i", "-u", "postgres", container, "sh", "-c",
            admin_shell([
                "psql", "--username=supabase_admin", "--dbname=postgres", "--no-password",
                "--set=ON_ERROR_STOP=0",
            ]),
        ],
        input_bytes=globals_sql,
        check=False,
    )
    unexpected = []
    for line in globals_result.stderr.decode("utf-8", errors="replace").splitlines():
        if "ERROR:" in line and "already exists" not in line:
            unexpected.append(redact(line))
    if unexpected or globals_result.returncode not in {0, 3}:
        fail(unexpected[0] if unexpected else "Role restore failed")
    clear_image_default_privileges(container)
    remote = f"/tmp/boulio-restore-{secrets.token_hex(6)}.dump"
    try:
        stage_dump(container, database, remote)
        run(docker_base() + [
            "exec", "-u", "postgres", container, "sh", "-c",
            admin_shell([
                "pg_restore", "--exit-on-error", "--clean", "--if-exists",
                "--no-password", "--dbname=postgres", "--username=supabase_admin",
                remote,
            ]),
        ])
    finally:
        subprocess.run(docker_base() + ["exec", "-u", "root", container, "rm", "-f", remote], check=False)
    elapsed = time.monotonic() - started
    print(json.dumps({"ok": True, "id": manifest["id"], "restore_seconds": round(elapsed, 3)}, sort_keys=True))


def command_restore_secrets() -> None:
    if "--output" not in sys.argv:
        fail("restore-secrets requires --output")
    output = Path(sys.argv[sys.argv.index("--output") + 1])
    if output.exists():
        fail("Refusing to overwrite an existing secrets file")
    backup_id = None
    if "--backup-id" in sys.argv:
        backup_id = sys.argv[sys.argv.index("--backup-id") + 1]
    snapshot, _manifest, passphrase = load_snapshot(backup_id)
    plaintext = decrypt_bytes((snapshot / "secrets.env.enc").read_bytes(), passphrase)
    write_private(output, plaintext)
    print(json.dumps({"ok": True, "bytes": len(plaintext)}, sort_keys=True))


def inventory(container: str) -> dict[str, object]:
    schemas = psql(
        container,
        """
        select coalesce(json_agg(nspname order by nspname), '[]'::json)::text
        from pg_namespace
        where nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
          and nspname not like 'pg_temp%'
          and nspname not like 'pg_toast_temp%';
        """,
    )
    tables = psql(
        container,
        """
        select coalesce(json_agg(json_build_object('schema', schemaname, 'name', tablename)
               order by schemaname, tablename), '[]'::json)::text
        from pg_tables
        where schemaname in ('auth', 'public', 'boulio_deploy');
        """,
    )
    counts: dict[str, int] = {}
    for table in json.loads(tables):
        schema = table["schema"]
        name = table["name"]
        if not SAFE_IDENTIFIER.fullmatch(schema) or not SAFE_IDENTIFIER.fullmatch(name):
            fail("Unexpected table identifier")
        counts[f"{schema}.{name}"] = int(psql(container, f"select count(*) from {schema}.{name};"))
    grants = psql(
        container,
        """
        select coalesce(json_agg(row_to_json(g) order by g.kind, g.schema, g.name, g.grantee, g.privilege), '[]'::json)::text
        from (
          select 'schema' as kind, n.nspname as schema, '' as name,
                 coalesce(grantee.rolname, 'PUBLIC') as grantee, a.privilege_type as privilege
          from pg_namespace n
          cross join lateral aclexplode(coalesce(n.nspacl, acldefault('n'::"char", n.nspowner))) as a
          left join pg_roles grantee on grantee.oid = a.grantee
          where n.nspname in ('auth', 'public', 'boulio_deploy')
          union all
          select 'relation', n.nspname, c.relname,
                 coalesce(grantee.rolname, 'PUBLIC'), a.privilege_type
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          cross join lateral aclexplode(coalesce(
            c.relacl,
            acldefault(case when c.relkind = 'S' then 'S'::"char" else 'r'::"char" end, c.relowner)
          )) as a
          left join pg_roles grantee on grantee.oid = a.grantee
          where n.nspname in ('auth', 'public', 'boulio_deploy')
            and c.relkind in ('r', 'p', 'v', 'm', 'S')
        ) g;
        """,
    )
    functions = psql(
        container,
        """
        select coalesce(json_object_agg(schema, total), '{}'::json)::text
        from (
          select n.nspname as schema, count(*) as total
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('auth', 'public', 'boulio_deploy')
          group by n.nspname
        ) s;
        """,
    )
    roles = psql(
        container,
        """
        select coalesce(json_agg(json_build_object(
          'name', rolname, 'super', rolsuper, 'login', rolcanlogin,
          'createdb', rolcreatedb, 'createrole', rolcreaterole, 'replication', rolreplication
        ) order by rolname), '[]'::json)::text
        from pg_roles
        where rolname not like 'pg_%';
        """,
    )
    role_hashes = psql(
        container,
        """
        select coalesce(json_object_agg(rolname, encode(sha256(convert_to(rolpassword, 'UTF8')), 'hex')
               order by rolname), '{}'::json)::text
        from pg_authid
        where rolpassword is not null;
        """,
    )
    rls = psql(
        container,
        """
        select coalesce(json_agg(json_build_object('name', c.relname, 'rls', c.relrowsecurity)
               order by c.relname), '[]'::json)::text
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r';
        """,
    )
    marker = int(psql(
        container,
        "select count(*) from public.lottery_results where source = 'backup-drill' and result_date = date '2099-01-01';",
    ))
    settings = psql(
        container,
        """
        select coalesce(json_object_agg(name, setting), '{}'::json)::text
        from pg_settings
        where name in ('wal_level', 'archive_mode', 'archive_timeout');
        """,
    )
    return {
        "schemas": json.loads(schemas),
        "counts": counts,
        "grants_sha256": sha256(grants.encode()),
        "grants": json.loads(grants),
        "functions": json.loads(functions),
        "roles": json.loads(roles),
        "role_hashes": json.loads(role_hashes),
        "rls": json.loads(rls),
        "marker_rows": marker,
        "auth_users": counts.get("auth.users", 0),
        "wal": json.loads(settings),
    }


def command_inventory() -> None:
    container = sys.argv[sys.argv.index("--container") + 1]
    output = Path(sys.argv[sys.argv.index("--output") + 1])
    write_private(output, (json.dumps(inventory(container), sort_keys=True) + "\n").encode())
    print(json.dumps({"ok": True}, sort_keys=True))


def command_seed_marker() -> None:
    container = sys.argv[sys.argv.index("--container") + 1]
    psql(
        container,
        """
        insert into public.lottery_results (state, game, draw, result_date, numbers, source)
        values ('Florida', 'Pick 3', 'Midday', date '2099-01-01', array['1','2','3'], 'backup-drill');
        """,
    )
    print(json.dumps({"ok": True}, sort_keys=True))


def command_verify_secrets() -> None:
    backup_id = None
    if "--backup-id" in sys.argv:
        backup_id = sys.argv[sys.argv.index("--backup-id") + 1]
    snapshot, _manifest, passphrase = load_snapshot(backup_id)
    plaintext = decrypt_bytes((snapshot / "secrets.env.enc").read_bytes(), passphrase)
    if plaintext != env_file().read_bytes():
        fail("Secrets bundle does not match the current environment file")
    print(json.dumps({"ok": True, "bytes": len(plaintext)}, sort_keys=True))


def command_probe_signup() -> None:
    import base64

    values = load_env()
    anon = values.get("ANON_KEY", "")
    if not anon:
        fail("ANON_KEY is empty")
    email = f"backup-drill-{secrets.token_hex(8)}@example.com"
    password = secrets.token_urlsafe(18)
    body = json.dumps({"email": email, "password": password}).encode()
    script = "\n".join([
        "set -eu",
        "headers=",
        "trap 'rm -f \"$headers\" /tmp/boulio-signup-body' EXIT",
        f"key=$(printf '%s' '{base64.b64encode(anon.encode()).decode()}' | base64 -d)",
        f"body=$(printf '%s' '{base64.b64encode(body).decode()}' | base64 -d)",
        "headers=$(mktemp)",
        "wget --quiet --server-response --output-document=/tmp/boulio-signup-body --header=\"Content-Type: application/json\" --header=\"apikey: $key\" --header=\"Authorization: Bearer $key\" --post-data=\"$body\" http://127.0.0.1:9999/signup 2>\"$headers\" || true",
        "awk 'match($0, /HTTP\\//) { status=$2 } END { print status }' \"$headers\"",
    ])
    result = run(docker_base() + ["exec", "-i", "boulio-supabase-auth", "sh", "-s"], input_bytes=script.encode(), check=False)
    status = result.stdout.decode().strip().splitlines()[-1] if result.stdout.strip() else ""
    if status != "200":
        detail = redact(result.stderr.decode("utf-8", errors="replace")).strip().splitlines()
        fail(f"Probe signup returned {status or 'no status'}" + (f": {detail[-1]}" if detail else ""))
    print(json.dumps({"ok": True, "status": 200}, sort_keys=True))


def command_compare() -> None:
    left = json.loads(Path(sys.argv[sys.argv.index("--left") + 1]).read_text(encoding="utf-8"))
    right = json.loads(Path(sys.argv[sys.argv.index("--right") + 1]).read_text(encoding="utf-8"))
    mismatches: list[str] = []
    for field in ("schemas", "counts", "grants_sha256", "functions", "roles", "rls", "marker_rows", "auth_users"):
        if left.get(field) != right.get(field):
            mismatches.append(field)
    if left.get("grants") != right.get("grants"):
        def grant_key(item: dict[str, object]) -> tuple[str, str, str, str, str]:
            return (
                str(item.get("kind", "")),
                str(item.get("schema", "")),
                str(item.get("name", "")),
                str(item.get("grantee", "")),
                str(item.get("privilege", "")),
            )
        left_grants = {grant_key(item) for item in left.get("grants") or []}
        right_grants = {grant_key(item) for item in right.get("grants") or []}
        missing = sorted(left_grants - right_grants)[:8]
        extra = sorted(right_grants - left_grants)[:8]
        mismatches.append(f"grants missing={missing} extra={extra}")
    if left.get("role_hashes") != right.get("role_hashes"):
        mismatches.append("role_password_hashes")
    if left.get("marker_rows") != 1 or right.get("marker_rows") != 1:
        mismatches.append("marker_missing")
    if int(left.get("auth_users") or 0) < 1:
        mismatches.append("auth_users_missing")
    required = {"auth", "public", "boulio_deploy"}
    if not required <= set(left.get("schemas") or []) or not required <= set(right.get("schemas") or []):
        mismatches.append("required_schemas")
    if mismatches:
        fail("Restore inventory mismatch: " + ", ".join(mismatches))
    print(json.dumps({
        "ok": True,
        "auth_users": left["auth_users"],
        "tables": len(left["counts"]),
        "marker_rows": left["marker_rows"],
        "schemas": len(left["schemas"]),
        "roles": len(left["roles"]),
    }, sort_keys=True))


def _verify_service_examples(examples: Path) -> None:
    for name, program in (
        ("boulio-backup.service", "backup.py backup"),
        ("boulio-backup-check.service", "backup.py check"),
        ("boulio-backup-alert.service", "backup-alert.sh"),
    ):
        text = (examples / name).read_text(encoding="utf-8")
        exec_lines = [line for line in text.splitlines() if line.startswith("ExecStart=")]
        if not exec_lines or any("sudo" in line or "/opt/boulio/repository" in line for line in exec_lines):
            fail(f"{name} is not an unattended root service")
        if f"ExecStart={INSTALL_ROOT}/{program.split()[0]}" not in text:
            fail(f"{name} does not run the protected backup program")
        if name != "boulio-backup-alert.service" and "BOULIO_DEPLOY_ROOT=/opt/boulio/repository/deploy/self-hosted" not in text:
            fail(f"{name} does not use the deployed configuration")


def expect_backup_error(action) -> None:
    try:
        action()
    except BackupError:
        return
    fail("Expected a backup integrity failure")


def sample_manifest(stamp: str, files: dict[str, bytes]) -> dict[str, object]:
    created = datetime.now(timezone.utc).replace(microsecond=0)
    return {
        "cipher": CIPHER,
        "created_at": created.isoformat().replace("+00:00", "Z"),
        "database_bytes": len(files["database.dump.enc"]),
        "database_plaintext_bytes": 1,
        "database_sha256": sha256(files["database.dump.enc"]),
        "git_commit": "abc123",
        "globals_bytes": len(files["globals.sql.enc"]),
        "globals_plaintext_bytes": 1,
        "globals_sha256": sha256(files["globals.sql.enc"]),
        "id": stamp,
        "postgres_image": "supabase/postgres:test",
        "secrets_bytes": len(files["secrets.env.enc"]),
        "secrets_sha256": sha256(files["secrets.env.enc"]),
        "toc_entries": 4,
    }


def store_snapshot(root: Path, stamp: str, payload: bytes, passphrase: str) -> Path:
    daily = root / "daily" / stamp
    files = {
        "globals.sql.enc": payload + b"-globals",
        "database.dump.enc": payload + b"-database",
        "secrets.env.enc": payload + b"-secrets",
    }
    write_ciphertext(daily, files)
    finalize_snapshot(daily, sample_manifest(stamp, files), passphrase)
    return daily


def command_self_test() -> None:
    passphrase = secrets.token_urlsafe(48)
    plaintext = b"backup-self-test"
    ciphertext = encrypt_bytes(plaintext, passphrase)
    if decrypt_bytes(ciphertext, passphrase) != plaintext:
        fail("Encrypt round trip failed")
    tampered_bytes = bytearray(ciphertext)
    tampered_bytes[-1] ^= 1
    expect_backup_error(lambda: decrypt_bytes(bytes(tampered_bytes), passphrase))
    manifest = sign_manifest({
        "cipher": CIPHER,
        "created_at": "2026-12-09T00:00:00Z",
        "database_bytes": 3,
        "database_sha256": "a",
        "git_commit": "abc123",
        "globals_bytes": 2,
        "globals_sha256": "b",
        "id": "20261209T000000Z-aaaaaa",
        "offsite": "not_configured",
        "postgres_image": "supabase/postgres:test",
        "secrets_bytes": 1,
        "secrets_sha256": "c",
        "toc_entries": 4,
    }, passphrase)
    verify_manifest(manifest, passphrase)
    for field, value in (
        ("database_sha256", "z"),
        ("id", "20260101T000000Z-ffffff"),
        ("git_commit", "deadbeef"),
        ("postgres_image", "other-image"),
        ("toc_entries", 0),
        ("offsite", "copied"),
    ):
        changed = dict(manifest)
        changed[field] = value
        expect_backup_error(lambda item=changed: verify_manifest(item, passphrase))
    kept = select_keep([f"2026120{i}T000000Z-aaaaaa" for i in range(1, 10)], 7)
    if len(kept) != 7 or "20261201T000000Z-aaaaaa" in kept or "20261209T000000Z-aaaaaa" not in kept:
        fail("Retention selection failed")
    week = iso_week("20261209T120000Z-aaaaaa")
    if not re.fullmatch(r"\d{4}-W\d{2}", week):
        fail("Week label failed")
    os.environ["BACKUP_UNATTENDED"] = "1"
    try:
        expected_docker = ["docker"] if os.geteuid() == 0 else ["sudo", "-n", "docker"]
        if docker_base() != expected_docker:
            fail("Unattended backup must refuse an interactive sudo prompt")
    finally:
        os.environ.pop("BACKUP_UNATTENDED", None)
    expect_backup_error(lambda: normalize_offsite_root("/tmp"))
    expect_backup_error(lambda: normalize_offsite_root("/var/backups"))
    expect_backup_error(lambda: normalize_offsite_root("/var/backups/boulio-backups/../../etc"))
    expect_backup_error(lambda: remote_offsite_dir("/var/backups/boulio-backups", "daily", "../etc"))
    expect_backup_error(lambda: remote_offsite_dir("/var/backups/boulio-backups", "daily", "not-an-id"))
    os.environ["BACKUP_SSH_IDENTITY"] = "/root/.ssh/boulio-backup"
    os.environ["BACKUP_SSH_KNOWN_HOSTS"] = "/root/.ssh/boulio-backup-known_hosts"
    ssh_preview = ssh_command("backup@backup-host", "true")
    if "sudo" in ssh_preview or "StrictHostKeyChecking=yes" not in ssh_preview or "IdentitiesOnly=yes" not in ssh_preview:
        fail("Unattended SSH is missing its dedicated key or host-key check")
    if "UserKnownHostsFile=/root/.ssh/boulio-backup-known_hosts" not in ssh_preview or "-i" not in ssh_preview:
        fail("Unattended SSH is missing its dedicated key or host-key check")
    os.environ["BACKUP_SSH_IDENTITY"] = "/root/.ssh/../boulio-backup"
    expect_backup_error(ssh_options)
    os.environ.pop("BACKUP_SSH_IDENTITY", None)
    os.environ.pop("BACKUP_SSH_KNOWN_HOSTS", None)
    os.environ["BACKUP_SSH_KNOWN_HOSTS"] = "/root/.ssh/boulio-backup-known_hosts"
    expect_backup_error(ssh_options)
    os.environ.pop("BACKUP_SSH_KNOWN_HOSTS", None)

    saved_env = {
        name: os.environ.get(name)
        for name in ("BACKUP_OFFSITE_DEST", "BACKUP_DIR", "BACKUP_KEY_FILE", "PATH", "FAKE_REMOTE_ROOT")
    }
    work = Path(tempfile.mkdtemp(prefix="boulio-backup-test-"))
    os.chmod(work, 0o700)
    try:
        first_id = "20261208T120000Z-aaaaaa"
        second_id = "20261209T130000Z-bbbbbb"
        if iso_week(first_id) != iso_week(second_id):
            fail("Regression dates are not in the same ISO week")
        local_offsite = work / "boulio-backups"
        os.environ["BACKUP_OFFSITE_DEST"] = str(local_offsite)
        root = work / "backups"
        key_path = work / "key"
        key_path.write_text(passphrase + "\n", encoding="utf-8")
        os.chmod(key_path, 0o600)
        os.environ["BACKUP_DIR"] = str(root)
        os.environ["BACKUP_KEY_FILE"] = str(key_path)
        first = store_snapshot(root, first_id, b"first", passphrase)
        weekly = root / "weekly" / iso_week(first_id)
        if os.path.samefile(weekly / "manifest.json", first / "manifest.json"):
            fail("Weekly manifest shares the daily manifest inode")
        weekly_manifest = (weekly / "manifest.json").read_bytes()
        weekly_database = sha256((weekly / "database.dump.enc").read_bytes())
        second = store_snapshot(root, second_id, b"second", passphrase)
        if (weekly / "manifest.json").read_bytes() != weekly_manifest:
            fail("A later daily backup overwrote the weekly manifest")
        if sha256((weekly / "database.dump.enc").read_bytes()) != weekly_database:
            fail("A later daily backup changed the weekly ciphertext")
        if json.loads(weekly_manifest.decode())["id"] != first_id:
            fail("Weekly snapshot does not preserve the first backup")
        original_daily = (second / "manifest.json").read_bytes()
        write_private(second / "manifest.json", original_daily + b"\n")
        if (weekly / "manifest.json").read_bytes() != weekly_manifest:
            fail("Rewriting a daily manifest changed the weekly manifest")
        write_private(second / "manifest.json", original_daily)
        if (local_offsite / "weekly" / iso_week(first_id) / "manifest.json").read_bytes() != weekly_manifest:
            fail("Off-site weekly manifest does not match the local weekly snapshot")
        checked = subprocess.run(
            [sys.executable, __file__, "check", "--require-offsite", "--max-age-hours", "1", "--backup-id", second_id],
            capture_output=True, check=False,
        )
        if checked.returncode != 0:
            fail("Off-site check did not verify the copied backup")
        remote_database = local_offsite / "daily" / second_id / "database.dump.enc"
        original_remote = remote_database.read_bytes()
        remote_database.write_bytes(original_remote[:-1] + bytes([original_remote[-1] ^ 1]))
        before_ids = list_offsite_ids("daily")
        expect_backup_error(lambda: publish_verified_copy(second, None, False, passphrase))
        if list_offsite_ids("daily") != before_ids:
            fail("Failed verification pruned off-site backups")
        remote_database.write_bytes(original_remote)
        manifest_path = local_offsite / "daily" / second_id / "manifest.json"
        saved_manifest = manifest_path.read_bytes()
        manifest_path.unlink()
        expect_backup_error(lambda: verify_offsite_files(second, "daily", second_id, passphrase))
        write_private(manifest_path, saved_manifest)
        shutil.rmtree(root / "daily" / first_id)
        recovered = locate_snapshot(root, first_id)
        if recovered != weekly or json.loads((recovered / "manifest.json").read_text())["id"] != first_id:
            fail("Weekly snapshot was not restorable after the daily copy was removed")

        fake_root = work / "remote-fs"
        fake_bin = work / "bin"
        fake_bin.mkdir(mode=0o700)
        fake_script = fake_bin / "remote-tool"
        fake_script.write_text(
            "#!/usr/bin/env python3\n"
            "import hashlib, os, shutil, sys\n"
            "from pathlib import Path\n"
            "store = Path(os.environ['FAKE_REMOTE_ROOT'])\n"
            "tool = Path(sys.argv[0]).name\n"
            "def unquote(token):\n"
            "    return token[1:-1] if len(token) >= 2 and token[0] == \"'\" and token[-1] == \"'\" else token\n"
            "def mapped(remote):\n"
            "    if not remote.startswith('/'):\n"
            "        sys.exit(2)\n"
            "    return store / remote.lstrip('/')\n"
            "if tool == 'scp':\n"
            "    remote = sys.argv[-1].split(':', 1)[1]\n"
            "    target = mapped(remote)\n"
            "    target.parent.mkdir(parents=True, exist_ok=True)\n"
            "    target.write_bytes(Path(sys.argv[-2]).read_bytes())\n"
            "    sys.exit(0)\n"
            "command = sys.argv[-1]\n"
            "if command.startswith('mkdir -p -m 700 -- '):\n"
            "    mapped(unquote(command.split(' -- ', 1)[1])).mkdir(parents=True, exist_ok=True)\n"
            "    sys.exit(0)\n"
            "if command.startswith('chmod 600 -- '):\n"
            "    sys.exit(0)\n"
            "if command.startswith('sha256sum -- '):\n"
            "    path = mapped(unquote(command.split(' -- ', 1)[1]))\n"
            "    if not path.is_file():\n"
            "        print('sha256sum: no such file', file=sys.stderr)\n"
            "        sys.exit(1)\n"
            "    sys.stdout.write(hashlib.sha256(path.read_bytes()).hexdigest() + '  ' + str(path) + '\\n')\n"
            "    sys.exit(0)\n"
            "if command.startswith('cat -- '):\n"
            "    path = mapped(unquote(command.split(' -- ', 1)[1]))\n"
            "    if not path.is_file():\n"
            "        print('cat: no such file', file=sys.stderr)\n"
            "        sys.exit(1)\n"
            "    sys.stdout.buffer.write(path.read_bytes())\n"
            "    sys.exit(0)\n"
            "if command.startswith('rm -rf -- '):\n"
            "    text = unquote(command.split(' -- ', 1)[1])\n"
            "    parts = [part for part in text.split('/') if part]\n"
            "    if 'boulio-backups' not in parts:\n"
            "        print('refusing rm', file=sys.stderr)\n"
            "        sys.exit(99)\n"
            "    index = parts.index('boulio-backups')\n"
            "    if len(parts) != index + 3 or parts[index + 1] not in {'daily', 'weekly'}:\n"
            "        print('refusing rm', file=sys.stderr)\n"
            "        sys.exit(99)\n"
            "    path = mapped(text)\n"
            "    if path.is_dir():\n"
            "        shutil.rmtree(path)\n"
            "    sys.exit(0)\n"
            "if command.startswith('if [ -d '):\n"
            "    quoted = command.split(\"'\", 2)[1]\n"
            "    path = mapped(quoted)\n"
            "    if path.is_dir():\n"
            "        for child in sorted(path.iterdir()):\n"
            "            print(child.name)\n"
            "    sys.exit(0)\n"
            "print('unsupported', file=sys.stderr)\n"
            "sys.exit(97)\n",
            encoding="utf-8",
        )
        os.chmod(fake_script, 0o755)
        os.symlink(fake_script, fake_bin / "ssh")
        os.symlink(fake_script, fake_bin / "scp")
        os.environ["FAKE_REMOTE_ROOT"] = str(fake_root)
        os.environ["PATH"] = str(fake_bin) + os.pathsep + os.environ.get("PATH", "")
        os.environ["BACKUP_OFFSITE_DEST"] = "tester@backup-host:/var/backups/boulio-backups"
        remote_root = work / "remote-backups"
        third_id = "20261209T140000Z-cccccc"
        third = store_snapshot(remote_root, third_id, b"remote", passphrase)
        note = fake_root / "var/backups/boulio-backups/operator-note"
        note.parent.mkdir(parents=True, exist_ok=True)
        note.write_text("keep", encoding="utf-8")
        odd = fake_root / "var/backups/boulio-backups/daily/not-a-backup"
        odd.mkdir(exist_ok=True)
        for index in range(1, 9):
            (fake_root / "var/backups/boulio-backups/daily" / f"2026010{index}T000000Z-aaaaaa").mkdir(exist_ok=True)
        for index in range(1, 6):
            (fake_root / "var/backups/boulio-backups/weekly" / f"2026-W0{index}").mkdir(exist_ok=True)
        real_week = iso_week(third_id)
        prune_offsite()
        daily_ids = list_offsite_ids("daily")
        weekly_ids = list_offsite_ids("weekly")
        if len(daily_ids) != DAILY_KEEP or third_id not in daily_ids or "20260101T000000Z-aaaaaa" in daily_ids:
            fail("Remote daily retention did not keep the seven newest snapshots")
        if len(weekly_ids) != WEEKLY_KEEP or real_week not in weekly_ids or "2026-W01" in weekly_ids:
            fail("Remote weekly retention did not keep the four newest snapshots")
        if not note.is_file() or not odd.is_dir():
            fail("Remote retention deleted a path outside the backup snapshots")
        remote_copy = fake_root / "var/backups/boulio-backups/daily" / third_id / "database.dump.enc"
        original_copy = remote_copy.read_bytes()
        remote_copy.write_bytes(original_copy[:-1] + bytes([original_copy[-1] ^ 1]))
        expect_backup_error(lambda: verify_offsite_files(third, "daily", third_id, passphrase))
        remote_copy.write_bytes(original_copy)
        (fake_root / "var/backups/boulio-backups/daily" / third_id / "manifest.json").unlink()
        expect_backup_error(lambda: verify_offsite_files(third, "daily", third_id, passphrase))
        remote_weekly = fake_root / "var/backups/boulio-backups/weekly" / real_week / "manifest.json"
        if remote_weekly.read_bytes() != (third / "manifest.json").read_bytes():
            fail("Remote weekly manifest does not match the local snapshot")
        if sha256((fake_root / "var/backups/boulio-backups/weekly" / real_week / "database.dump.enc").read_bytes()) != sha256((third / "database.dump.enc").read_bytes()):
            fail("Remote weekly ciphertext does not match the local snapshot")
    finally:
        shutil.rmtree(work)
        for name, value in saved_env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
    examples = Path(__file__).resolve().parents[1] / "examples"
    if (examples / "boulio-backup.service").is_file():
        _verify_service_examples(examples)
    checkout = Path(tempfile.mkdtemp(prefix="boulio-deploy-root-"))
    try:
        deploy = checkout / "deploy" / "self-hosted"
        deploy.mkdir(parents=True)
        (deploy / "docker-compose.yml").write_text(
            "image: supabase/postgres:17.6.1.136@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
            encoding="utf-8",
        )
        subprocess.run(["git", "init"], cwd=checkout, capture_output=True, check=True)
        subprocess.run(["git", "config", "user.email", "backup-test@example.com"], cwd=checkout, capture_output=True, check=True)
        subprocess.run(["git", "config", "user.name", "backup-test"], cwd=checkout, capture_output=True, check=True)
        subprocess.run(["git", "add", "deploy/self-hosted/docker-compose.yml"], cwd=checkout, capture_output=True, check=True)
        subprocess.run(["git", "commit", "-m", "deploy"], cwd=checkout, capture_output=True, check=True)
        expected = subprocess.run(["git", "rev-parse", "HEAD"], cwd=checkout, capture_output=True, text=True, check=True).stdout.strip()
        os.environ["BOULIO_DEPLOY_ROOT"] = str(deploy)
        if git_commit() != expected or "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" not in postgres_image():
            fail("Backup did not use the deployed commit and configuration")
    finally:
        os.environ.pop("BOULIO_DEPLOY_ROOT", None)
        shutil.rmtree(checkout)
    print(json.dumps({"ok": True, "self_test": True}, sort_keys=True))


def main() -> None:
    os.umask(0o077)
    if len(sys.argv) < 2:
        fail("Usage: backup.py backup|check|restore|restore-secrets|verify-secrets|inventory|seed-marker|probe-signup|compare|self-test")
    commands = {
        "backup": command_backup,
        "check": command_check,
        "restore": command_restore,
        "restore-secrets": command_restore_secrets,
        "verify-secrets": command_verify_secrets,
        "inventory": command_inventory,
        "seed-marker": command_seed_marker,
        "probe-signup": command_probe_signup,
        "compare": command_compare,
        "self-test": command_self_test,
    }
    command = commands.get(sys.argv[1])
    if command is None:
        fail("Unknown backup command")
    try:
        command()
    except BackupError as error:
        print(f"FAIL {error}", file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
