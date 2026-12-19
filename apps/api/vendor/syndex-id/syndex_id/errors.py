from __future__ import annotations


class SyndexIdError(Exception):
    """Provider or client failure whose message is a stable error code."""

    def __init__(self, error: str, *, status_code: int) -> None:
        self.error = error
        self.status_code = status_code
        super().__init__(error)


class TokenRejected(SyndexIdError):
    """Local ID or access token rejection. `reason` is a stable code."""

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__("invalid_token", status_code=401)

    def __repr__(self) -> str:
        return f"TokenRejected(reason={self.reason!r})"
