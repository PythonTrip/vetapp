from vetdietderm_api.messaging.router import conversation_preview


def test_conversation_preview_uses_text_then_attachment_labels() -> None:
    assert conversation_preview(
        "есть\r\nтекст", has_attachment=True, content_type="image/png", unsupported_attachment=False,
    ) == "есть текст"
    assert conversation_preview(
        " \n ", has_attachment=True, content_type="image/jpeg; charset=binary", unsupported_attachment=False,
    ) == "Изображение"
    assert conversation_preview(
        "", has_attachment=True, content_type="application/pdf", unsupported_attachment=False,
    ) == "PDF"
    assert conversation_preview(
        None, has_attachment=True, content_type="audio/ogg", unsupported_attachment=False,
        attachment_kind="voice",
    ) == "Голосовое"
    assert conversation_preview(
        None, has_attachment=True, content_type="text/plain", unsupported_attachment=False,
        attachment_kind="document",
    ) == "Документ"
    assert conversation_preview(
        None, has_attachment=True, content_type="text/plain", unsupported_attachment=False,
        attachment_kind="document", attachment_file_name="Результаты.txt",
    ) == "Результаты.txt"
    assert conversation_preview(
        None, has_attachment=False, content_type=None, unsupported_attachment=True,
    ) == "Файл не сохранён"
    assert conversation_preview(
        None, has_attachment=True, content_type="text/plain", unsupported_attachment=False,
    ) == "Сообщение без текста"
    assert conversation_preview(
        None, has_attachment=False, content_type=None, unsupported_attachment=False,
    ) == "Сообщение без текста"
