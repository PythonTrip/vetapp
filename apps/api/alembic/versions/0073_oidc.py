"""Separate hosted sign-in transactions and grants from legacy sessions."""

import sqlalchemy as sa
from alembic import op

revision = "0073_oidc"
down_revision = "0072_bot_command_plugins"


def upgrade():
    op.create_table(
        "oidc_logins",
        sa.Column("key_hash", sa.String(64), primary_key=True),
        *(sa.Column(name, sa.String(64), nullable=False) for name in ("state", "nonce", "verifier")),
        sa.Column("expires", sa.Float(), nullable=False, index=True),
    )
    op.create_table(
        "oidc_sessions",
        sa.Column("key_hash", sa.String(64), primary_key=True),
        sa.Column("subject", sa.String(36), nullable=False),
        sa.Column("access_token", sa.Text(), nullable=False),
        sa.Column("refresh_token", sa.Text()),
        sa.Column("access_expires", sa.Float(), nullable=False),
        sa.Column("expires", sa.Float(), nullable=False, index=True),
    )


def downgrade():
    op.drop_table("oidc_sessions")
    op.drop_table("oidc_logins")
