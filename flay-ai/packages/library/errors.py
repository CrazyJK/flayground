"""라이브러리 공용 오류."""

from __future__ import annotations


class HttpError(Exception):
    """상태 코드를 가진 오류. `apps/library` 가 JSON 오류 응답으로 바꾼다."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
