"""Confidential server client for the Syndex ID provider."""

from syndex_id.client import AuthorizationStart, SyndexIdClient
from syndex_id.config import ConfidentialClientConfig
from syndex_id.errors import SyndexIdError, TokenRejected
from syndex_id.models import (
    AccessTokenClaims,
    IdTokenClaims,
    Introspection,
    Membership,
    OrganizationMember,
    OrganizationMembersPage,
    OrganizationSelection,
    SystemRole,
    TokenSet,
    UserInfo,
)

__version__ = "0.1.0"

__all__ = [
    "AccessTokenClaims",
    "AuthorizationStart",
    "ConfidentialClientConfig",
    "IdTokenClaims",
    "Introspection",
    "Membership",
    "OrganizationMember",
    "OrganizationMembersPage",
    "OrganizationSelection",
    "SystemRole",
    "SyndexIdClient",
    "SyndexIdError",
    "TokenRejected",
    "TokenSet",
    "UserInfo",
]
