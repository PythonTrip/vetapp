"""Confidential server client for the Syndex ID provider."""

from syndex_id.client import SyndexIdClient
from syndex_id.config import ConfidentialClientConfig
from syndex_id.errors import SyndexIdError, TokenRejected
from syndex_id.models import (
    AccessTokenClaims,
    IdTokenClaims,
    Introspection,
    Membership,
    OrganizationSelection,
    TokenSet,
    UserInfo,
)

__version__ = "0.1.0"

__all__ = [
    "AccessTokenClaims",
    "ConfidentialClientConfig",
    "IdTokenClaims",
    "Introspection",
    "Membership",
    "OrganizationSelection",
    "SyndexIdClient",
    "SyndexIdError",
    "TokenRejected",
    "TokenSet",
    "UserInfo",
]
