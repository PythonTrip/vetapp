"""Replace JSON null clinical lists with empty arrays.

Revision ID: 0074_clinical_list_nulls
Revises: 0073_oidc
Create Date: 2026-12-25
"""

from typing import Sequence, Union

from alembic import op

revision: str = "0074_clinical_list_nulls"
down_revision: Union[str, Sequence[str], None] = "0073_oidc"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # The columns are NOT NULL, so only the JSONB value 'null' can be stored.
    for table, column in (
        ("patients", "allergies"),
        ("patients", "chronic_conditions"),
        ("encounters", "diagnoses"),
        ("encounters", "prescriptions"),
    ):
        op.execute(f"UPDATE {table} SET {column} = '[]'::jsonb WHERE {column} = 'null'::jsonb")


def downgrade() -> None:
    # Data repair only: the previous JSON nulls were invalid and are not restored.
    pass
