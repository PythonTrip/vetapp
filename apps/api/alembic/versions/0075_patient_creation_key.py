"""Remember the request key of a combined owner and patient creation.

Revision ID: 0075_patient_creation_key
Revises: 0074_clinical_list_nulls
Create Date: 2026-12-25
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0075_patient_creation_key"
down_revision: Union[str, Sequence[str], None] = "0074_clinical_list_nulls"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("patients", sa.Column("creation_key", sa.Uuid(), nullable=True))
    op.add_column("patients", sa.Column("creation_hash", sa.String(length=64), nullable=True))
    op.create_unique_constraint("uq_patients_creation_key", "patients", ["tenant_id", "creation_key"])


def downgrade() -> None:
    op.drop_constraint("uq_patients_creation_key", "patients", type_="unique")
    op.drop_column("patients", "creation_hash")
    op.drop_column("patients", "creation_key")
