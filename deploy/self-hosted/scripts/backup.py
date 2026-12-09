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
ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = ROOT / ".env"
COMPOSE_FILE = ROOT / "docker-compose.yml"
DAILY_KEEP = 7
WEEKLY_KEEP = 4
CIPHER = "aes-256-cbc-pbkdf2-sha256-hmac"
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


def load_env(path: Path = ENV_FILE) -> dict[str, str]:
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
    payload = {
        "cipher": manifest["cipher"],
        "created_at": manifest["created_at"],
        "database_bytes": manifest["database_bytes"],
        "database_sha256": manifest["database_sha256"],
        "globals_bytes": manifest["globals_bytes"],
        "globals_sha256": manifest["globals_sha256"],
        "secrets_bytes": manifest["secrets_bytes"],
        "secrets_sha256": manifest["secrets_sha256"],
    }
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
        ["git", "-C", str(ROOT), "rev-parse", "HEAD"],
        capture_output=True, text=True, check=False,
    )
    if result.returncode != 0:
        return "unknown"
    return result.stdout.strip()


def postgres_image() -> str:
    for line in COMPOSE_FILE.read_text(encoding="utf-8").splitlines():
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


def copy_offsite(snapshot: Path, passphrase: str) -> str:
    destination = os.environ.get("BACKUP_OFFSITE_DEST", "").strip()
    if not destination:
        return "not_configured"
    if destination.startswith("/"):
        target = Path(destination) / snapshot.name
        if target.exists():
            fail("Off-site snapshot already exists")
        target.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        os.chmod(target.parent, 0o700)
        shutil.copytree(snapshot, target, copy_function=shutil.copy2)
        for path in target.rglob("*"):
            os.chmod(path, 0o600 if path.is_file() else 0o700)
        verify_copied_snapshot(target, passphrase)
        return "copied"
    if "@" not in destination or ":" not in destination.split("@", 1)[-1]:
        fail("BACKUP_OFFSITE_DEST must be an absolute directory or user@host:/path")
    user_host, remote_path = destination.rsplit(":", 1)
    if not remote_path.startswith("/") or remote_path in {"/", "/tmp", "/var", "/home"}:
        fail("Remote backup path must be a dedicated absolute directory")
    if "boulio-backups" not in remote_path:
        fail("Remote backup path must contain boulio-backups")
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", user_host]
    remote_snapshot = f"{remote_path.rstrip('/')}/{snapshot.name}"
    run(ssh + [f"mkdir -p -m 700 {shell_quote(remote_path)} {shell_quote(remote_snapshot)}"])
    for path in sorted(snapshot.iterdir()):
        run([
            "scp", "-p", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            str(path), f"{user_host}:{remote_snapshot}/",
        ])
    run(ssh + [f"chmod 700 {shell_quote(remote_snapshot)} && chmod 600 {shell_quote(remote_snapshot)}/*"])
    return "copied"


def shell_quote(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_./@:-]+", value):
        fail("Refusing an unsafe remote path")
    return "'" + value.replace("'", "'\\''") + "'"


def verify_copied_snapshot(target: Path, passphrase: str) -> None:
    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    verify_manifest(manifest, passphrase)
    for name, field in (
        ("globals.sql.enc", "globals_sha256"),
        ("database.dump.enc", "database_sha256"),
        ("secrets.env.enc", "secrets_sha256"),
    ):
        data = (target / name).read_bytes()
        if sha256(data) != manifest[field]:
            fail("Copied backup ciphertext does not match its manifest")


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
    daily = root / "daily"
    weekly = root / "weekly"
    daily_ids = [path.name for path in daily.iterdir() if path.is_dir()] if daily.exists() else []
    weekly_ids = [path.name for path in weekly.iterdir() if path.is_dir()] if weekly.exists() else []
    keep_daily = select_keep(daily_ids, DAILY_KEEP)
    keep_weekly = select_keep(weekly_ids, WEEKLY_KEEP)
    for collection, keep in ((daily, keep_daily), (weekly, keep_weekly)):
        if not collection.exists():
            continue
        for path in collection.iterdir():
            if path.is_dir() and path.name not in keep:
                shutil.rmtree(path)


def link_snapshot(source: Path, destination: Path) -> None:
    if destination.exists():
        return
    destination.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    destination.mkdir(mode=0o700)
    os.chmod(destination, 0o700)
    for path in source.iterdir():
        target = destination / path.name
        try:
            os.link(path, target)
        except OSError:
            shutil.copy2(path, target)
        os.chmod(target, 0o600)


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


def write_snapshot_files(directory: Path, files: dict[str, bytes], manifest: dict[str, object]) -> None:
    directory.mkdir(parents=True, mode=0o700)
    os.chmod(directory.parent, 0o700)
    os.chmod(directory, 0o700)
    for name, data in files.items():
        write_private(directory / name, data)
    write_private(directory / "manifest.json", (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode())


def command_backup() -> None:
    started = time.monotonic()
    passphrase = read_passphrase(key_file())
    env_bytes = ENV_FILE.read_bytes()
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
    manifest = sign_manifest(manifest, passphrase)
    write_snapshot_files(snapshot, files, manifest)
    weekly_name = iso_week(stamp)
    weekly_dir = root / "weekly" / weekly_name
    if not weekly_dir.exists():
        link_snapshot(snapshot, weekly_dir)
    offsite = copy_offsite(snapshot, passphrase)
    manifest["offsite"] = offsite
    manifest = sign_manifest(manifest, passphrase)
    write_private(snapshot / "manifest.json", (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode())
    if weekly_dir.exists():
        write_private(weekly_dir / "manifest.json", (snapshot / "manifest.json").read_bytes())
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
    if not SAFE_IDENTIFIER.fullmatch(backup_id.replace("-", "_")) and not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}", backup_id):
        fail("Unsafe backup id")
    for collection in ("daily", "weekly"):
        candidate = root / collection / backup_id
        if candidate.is_dir():
            return candidate
    fail("Backup id was not found")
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
    if require_offsite and manifest.get("offsite") != "copied":
        fail("Backup has not been copied off the server")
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
    if plaintext != ENV_FILE.read_bytes():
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


def command_self_test() -> None:
    passphrase = secrets.token_urlsafe(48)
    plaintext = b"backup-self-test"
    ciphertext = encrypt_bytes(plaintext, passphrase)
    if decrypt_bytes(ciphertext, passphrase) != plaintext:
        fail("Encrypt round trip failed")
    tampered = bytearray(ciphertext)
    tampered[-1] ^= 1
    try:
        decrypt_bytes(bytes(tampered), passphrase)
    except BackupError:
        pass
    else:
        fail("Tampered ciphertext decrypted")
    manifest = sign_manifest({
        "cipher": CIPHER,
        "created_at": "2026-12-09T00:00:00Z",
        "database_bytes": 3,
        "database_sha256": "a",
        "globals_bytes": 2,
        "globals_sha256": "b",
        "secrets_bytes": 1,
        "secrets_sha256": "c",
    }, passphrase)
    verify_manifest(manifest, passphrase)
    manifest["database_sha256"] = "z"
    try:
        verify_manifest(manifest, passphrase)
    except BackupError:
        pass
    else:
        fail("Tampered manifest verified")
    kept = select_keep([f"2026120{i}T000000Z-aaaaaa" for i in range(1, 10)], 7)
    if len(kept) != 7 or "20261201T000000Z-aaaaaa" in kept or "20261209T000000Z-aaaaaa" not in kept:
        fail("Retention selection failed")
    week = iso_week("20261209T120000Z-aaaaaa")
    if not re.fullmatch(r"\d{4}-W\d{2}", week):
        fail("Week label failed")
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
