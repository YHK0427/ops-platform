"""surveys.push_on_open: 예약 열기 때 알림을 보낼지

Revision ID: c1e5a7b9d3f4
Revises: b9d1f3a5c7e2
Create Date: 2026-11-30
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'c1e5a7b9d3f4'
down_revision: Union[str, None] = 'b9d1f3a5c7e2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("surveys", sa.Column("push_on_open", sa.Boolean(), nullable=False, server_default="true"))


def downgrade() -> None:
    op.drop_column("surveys", "push_on_open")
