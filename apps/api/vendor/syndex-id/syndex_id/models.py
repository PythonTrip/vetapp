from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from syndex_id.errors import SyndexIdError

_MODEL = ConfigDict(extra="ignore", frozen=True, hide_input_in_errors=True)
SystemRole = Literal["super_admin", "owner", "admin", "member", "viewer"]


class TokenSet(BaseModel):
    model_config = _MODEL

    access_token: str = Field(min_length=1, repr=False)
    token_type: str
    expires_in: int = Field(ge=0)
    scope: str
    id_token: str | None = Field(default=None, repr=False)
    refresh_token: str | None = Field(default=None, repr=False)

    @field_validator("token_type")
    @classmethod
    def _bearer(cls, value: str) -> str:
        if value.lower() != "bearer":
            raise ValueError("unsupported token type")
        return "Bearer"

    def __repr__(self) -> str:
        return (
            "TokenSet("
            f"token_type={self.token_type!r}, expires_in={self.expires_in!r}, "
            f"scope={self.scope!r}, has_id_token={self.id_token is not None}, "
            f"has_refresh_token={self.refresh_token is not None})"
        )


class IdTokenClaims(BaseModel):
    model_config = _MODEL

    iss: str = Field(min_length=1)
    sub: str = Field(min_length=1)
    aud: str = Field(min_length=1)
    iat: int = Field(ge=0)
    exp: int = Field(ge=0)
    nonce: str | None = Field(default=None, min_length=1)
    auth_time: int | None = Field(default=None, ge=0)
    nbf: int | None = Field(default=None, ge=0)
    system_role: SystemRole | None = None


class AccessTokenClaims(BaseModel):
    model_config = _MODEL

    iss: str = Field(min_length=1)
    sub: str = Field(min_length=1)
    aud: str = Field(min_length=1)
    iat: int = Field(ge=0)
    exp: int = Field(ge=0)
    client_id: str = Field(min_length=1)
    jti: str = Field(min_length=1)
    scope: str
    sid: str | None = Field(default=None, min_length=1)
    org_id: str | None = Field(default=None, min_length=1)
    nbf: int | None = Field(default=None, ge=0)
    system_role: SystemRole | None = None

    @property
    def scopes(self) -> frozenset[str]:
        if not self.scope:
            return frozenset()
        return frozenset(self.scope.split(" "))


class UserInfo(BaseModel):
    model_config = _MODEL

    sub: str | None = None
    name: str | None = None
    email: str | None = None
    email_verified: bool | None = None


class Membership(BaseModel):
    model_config = _MODEL

    org_id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=2048)
    org_role: str = Field(min_length=1, max_length=128)


class OrganizationSelection(BaseModel):
    model_config = _MODEL

    memberships: list[Membership]
    selected_organization_id: str | None = None


class OrganizationMember(BaseModel):
    model_config = _MODEL

    user_id: str = Field(min_length=1, max_length=128)
    email: str = Field(min_length=1, max_length=320)
    display_name: str | None = Field(max_length=120)
    org_role: Literal["owner", "admin", "member", "viewer"]


class OrganizationMembersPage(BaseModel):
    model_config = _MODEL

    members: list[OrganizationMember] = Field(max_length=200)
    next_after: str | None = Field(min_length=1, max_length=128)


class Introspection(BaseModel):
    model_config = _MODEL

    active: bool
    iss: str | None = None
    sub: str | None = None
    aud: str | None = None
    iat: int | None = None
    exp: int | None = None
    client_id: str | None = None
    jti: str | None = None
    token_type: str | None = None
    scope: str | None = None
    org_id: str | None = None
    system_role: SystemRole | None = None


class ProviderMetadata(BaseModel):
    model_config = _MODEL

    issuer: str
    token_endpoint: str
    revocation_endpoint: str
    introspection_endpoint: str
    userinfo_endpoint: str
    jwks_uri: str
    grant_types_supported: list[str]
    id_token_signing_alg_values_supported: list[str]
    code_challenge_methods_supported: list[str]


def parse_model[ModelT: BaseModel](
    schema: type[ModelT], document: object, *, status_code: int
) -> ModelT:
    if not isinstance(document, dict):
        raise SyndexIdError("invalid_response", status_code=status_code)
    try:
        return schema.model_validate(document)
    except ValidationError:
        raise SyndexIdError("invalid_response", status_code=status_code) from None
