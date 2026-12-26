"""Tie running API, Bot Builder and frontend images to one source revision.

    release_images.py build  [options] -- <docker compose options>
    release_images.py verify [options] -- <docker compose options>

``build`` builds the three images from the checked out commit and stores their
image IDs and Compose configuration hashes. ``verify`` compares the running
containers with that record. Only service names, revisions and image IDs are
printed: the Compose configuration holds secrets and never leaves this process.
"""

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
SERVICES = ("api", "bot-builder", "frontend")
LABEL = "org.opencontainers.image.revision"
DEFAULT_RECORD = REPO_ROOT / "infra" / ".tmp" / "release-record.json"
DIRTY = "-dirty"


class ReleaseError(Exception):
    pass


def run(command, *, env=None, stream=False, stdin=None):
    # stderr is dropped: Compose errors can quote configuration values.
    result = subprocess.run(
        command,
        env=env,
        input=stdin,
        stdout=None if stream else subprocess.PIPE,
        stderr=None if stream else subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode != 0:
        name = " ".join(command[:2])
        raise ReleaseError(f"'{name}' failed with exit code {result.returncode}")
    return "" if stream else result.stdout.strip()


def git(*args):
    return run(["git", "-C", str(REPO_ROOT), *args])


def source_revision(allow_dirty):
    revision = git("rev-parse", "HEAD")
    if not re.fullmatch(r"[0-9a-f]{40,64}", revision):
        raise ReleaseError("The source revision could not be determined")
    if not git("status", "--porcelain", "--untracked-files=all"):
        return revision
    if not allow_dirty:
        raise ReleaseError(
            "The checkout has uncommitted changes; commit them before building"
        )
    return revision + DIRTY


def image_revision(image_id):
    # Parsed here: a Go template fails on an image that has no labels at all.
    config = json.loads(
        run(["docker", "image", "inspect", "--format", "{{json .Config}}", image_id])
    )
    return (config.get("Labels") or {}).get(LABEL, "")


def build(compose, record_path, allow_dirty):
    revision = source_revision(allow_dirty)
    # A failed build must not leave an earlier record looking current.
    record_path.unlink(missing_ok=True)
    env = {**os.environ, "VCS_REVISION": revision}
    run([*compose, "build", *SERVICES], env=env, stream=True)
    if source_revision(allow_dirty) != revision:
        raise ReleaseError("The checkout changed during the build")

    # Compose 2.40 config --hash skips service env_file values that up uses.
    # Hash the resolved model via stdin, without interpolating secrets again.
    resolved = run([*compose, "config", "--format", "json"], env=env)
    config = json.loads(resolved)
    service_hashes = run(
        ["docker", "compose", "-f", "-", "config", "--no-interpolate", "--hash", "*"],
        env=env,
        stdin=resolved,
    )
    hashes = dict(
        line.split()
        for line in service_hashes.splitlines()
    )
    services = {}
    for service in SERVICES:
        name = config["services"][service].get("image") or (
            f"{config['name']}-{service}"
        )
        image_id = run(["docker", "image", "inspect", "--format", "{{.Id}}", name])
        if image_revision(image_id) != revision:
            raise ReleaseError(f"{service}: built image lacks the source revision")
        services[service] = {"image_id": image_id, "config_hash": hashes[service]}

    record_path.parent.mkdir(parents=True, exist_ok=True)
    record_path.write_text(
        json.dumps({"revision": revision, "services": services}, indent=2) + "\n",
        encoding="utf-8",
    )
    for service, built in services.items():
        print(f"{service}: built revision={revision} image={built['image_id']}")


def verify(compose, record_path, allow_dirty, expected_revision):
    try:
        record = json.loads(record_path.read_text(encoding="utf-8"))
        revision = record["revision"]
        services = {
            name: (
                record["services"][name]["image_id"],
                record["services"][name]["config_hash"],
            )
            for name in SERVICES
        }
    except (OSError, ValueError, KeyError, TypeError):
        raise ReleaseError("The build record is missing or unreadable") from None
    if not revision:
        raise ReleaseError("The build record has no revision")
    if revision.endswith(DIRTY) and not allow_dirty:
        raise ReleaseError(f"The record was built from uncommitted code: {revision}")
    if expected_revision and revision != expected_revision:
        raise ReleaseError(
            f"The record holds revision {revision}, expected {expected_revision}"
        )

    failed = False
    for service, (image_id, config_hash) in services.items():
        containers = run([*compose, "ps", "--all", "--quiet", service]).split()
        if len(containers) != 1:
            print(f"{service}: MISMATCH expected one container, got {len(containers)}")
            failed = True
            continue
        running_id, running, running_hash = run(
            [
                "docker",
                "inspect",
                "--format",
                (
                    "{{.Image}}|{{.State.Running}}|"
                    '{{index .Config.Labels "com.docker.compose.config-hash"}}'
                ),
                containers[0],
            ]
        ).split("|")
        declared = image_revision(running_id)
        problems = []
        if running != "true":
            problems.append("container is not running")
        if running_id != image_id:
            problems.append(f"image differs from recorded {image_id}")
        if declared != revision:
            problems.append(f"revision differs from recorded {revision}")
        if running_hash != config_hash:
            problems.append("launch configuration differs from the build record")
        status = f"MISMATCH {'; '.join(problems)}" if problems else "OK"
        print(
            f"{service}: {status} revision={declared or 'missing'} image={running_id}"
        )
        failed = failed or bool(problems)
    if failed:
        raise ReleaseError("Running containers do not match the build record")


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    split = argv.index("--") if "--" in argv else len(argv)
    parser = argparse.ArgumentParser(
        description="Build release images and verify the running containers.",
        epilog="Put Docker Compose options after '--'.",
    )
    parser.add_argument("action", choices=("build", "verify"))
    parser.add_argument("--record", type=Path, default=DEFAULT_RECORD)
    parser.add_argument(
        "--allow-dirty",
        action="store_true",
        help="for local tests: build uncommitted code, labelled '<commit>-dirty'",
    )
    parser.add_argument("--revision", help="verify: the commit that passed CI")
    args = parser.parse_args(argv[:split])
    compose = ["docker", "compose", *argv[split + 1 :]]
    try:
        if args.action == "build":
            build(compose, args.record, args.allow_dirty)
        else:
            verify(compose, args.record, args.allow_dirty, args.revision)
    except ReleaseError as error:
        print(f"release {args.action} failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
