"""Store structured clinic command replies and queued Telegram parse modes."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0061_command_reply_documents"
down_revision = "0060_clinic_bot_flows"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clinic_bot_commands", sa.Column("reply_document", JSONB()))
    op.execute("""
        UPDATE clinic_bot_commands
        SET reply_document = jsonb_build_object(
            'version', 1,
            'blocks', jsonb_build_array(jsonb_build_object(
                'text', reply_text, 'quote', false, 'marks', '[]'::jsonb
            ))
        )
    """)
    op.alter_column("clinic_bot_commands", "reply_document", nullable=False)
    op.add_column("conversation_messages", sa.Column("body_parse_mode", sa.Text()))
    op.create_check_constraint(
        "ck_conversation_messages_body_parse_mode", "conversation_messages", "body_parse_mode = 'HTML'",
    )


def downgrade() -> None:
    # Older workers send queued bodies as plain text. Keep completed message bodies as sent.
    op.execute("""
        UPDATE conversation_messages
        SET body = replace(replace(replace(
            regexp_replace(body, '<(b|i|u|blockquote|a href="[^"]*")>|</(b|i|u|blockquote|a)>', '', 'g'),
            '&lt;', '<'), '&gt;', '>'), '&amp;', '&')
        WHERE body_parse_mode = 'HTML' AND delivery_status <> 'sent'
    """)
    op.execute("""
        UPDATE clinic_bot_commands
        SET reply_text = COALESCE((
            SELECT string_agg(block->>'text', chr(10) ORDER BY position)
            FROM jsonb_array_elements(reply_document->'blocks') WITH ORDINALITY AS blocks(block, position)
        ), '')
    """)
    op.drop_constraint("ck_conversation_messages_body_parse_mode", "conversation_messages", type_="check")
    op.drop_column("conversation_messages", "body_parse_mode")
    op.drop_column("clinic_bot_commands", "reply_document")
