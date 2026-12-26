"""Check the effective VetApp VPS configuration without printing credentials."""

import json
import subprocess
import sys


def main() -> int:
    result = subprocess.run(
        ["docker", "compose", "config", "--format", "json"],
        capture_output=True,
        check=False,
    )
    if result.returncode:
        sys.exit("Compose configuration failed. Run from infra and check COMPOSE_FILE.")

    services = json.loads(result.stdout)["services"]
    required = {"openid", "email", "organizations", "organization_members", "offline_access"}
    credentials = ("OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET")
    settings = (*credentials, "OIDC_ISSUER", "BFF_SCOPES", "BFF_LOCAL_CLINIC", "BFF_LOCAL_MIGRATION")
    api = services.get("api", {}).get("environment", {})
    for name in ("api", "bot-builder"):
        service = services.get(name, {})
        env = service.get("environment", {})
        hosts = service.get("extra_hosts", [])
        if not any(host.partition("=")[0].partition(":")[0] == "syndexid.syndex-ai.ru" for host in hosts):
            sys.exit(f"{name}: missing Syndex ID host mapping. Check compose.vps.yml.")
        if not all(env.get(key) for key in credentials):
            sys.exit(f"{name}: missing OIDC credentials. Check staff-login.env.")
        if (env.get("BFF_EMBEDDED_LOCAL") or "").lower() != "true":
            sys.exit(f"{name}: embedded login disabled.")
        if not required <= set((env.get("BFF_SCOPES") or "").split()):
            sys.exit(f"{name}: incomplete BFF_SCOPES.")
        if any(env.get(key) != api.get(key) for key in settings):
            sys.exit(f"{name}: sign-in settings differ from API.")
    print("VetApp VPS: API and bot-builder login configuration OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
